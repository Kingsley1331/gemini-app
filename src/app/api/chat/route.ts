import {
  GoogleGenerativeAI,
  Part,
  HarmCategory,
  HarmBlockThreshold,
} from "@google/generative-ai";
import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";
import { DEFAULT_CHAT_MODEL_ID } from "@/lib/chat-models";
import {
  componentEditResponseFormatInstruction,
  previewEditResponseFormatInstruction,
} from "@/lib/preview-edit-response";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Provider = "gemini" | "openai" | "anthropic";
const MAX_CHAT_REQUEST_SIZE_BYTES = 4_500_000;
const LARGE_CHAT_REQUEST_WARNING_BYTES = 3_500_000;

interface ChatRequestClientMeta {
  estimatedBytes?: number;
  trimmedHistory?: boolean;
  droppedHistoryCount?: number;
  historyWindow?: number | null;
  hasCurrentTurnAttachment?: boolean;
  hasPreviewContext?: boolean;
  hasAssetContext?: boolean;
}

interface ChatRequestBody {
  messages?: unknown;
  model?: unknown;
  systemInstruction?: unknown;
  responseMode?: unknown;
  clientMeta?: ChatRequestClientMeta;
}

type ChatResponseMode =
  | "default"
  | "preview_edit_compact"
  | "component_edit_compact";

function getProvider(modelId: string): Provider {
  if (modelId.startsWith("gemini-")) return "gemini";
  if (modelId.startsWith("gpt-")) return "openai";
  if (modelId.startsWith("claude-")) return "anthropic";
  return "gemini"; // fallback
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getUpstreamStatusCode(error: unknown): number | null {
  if (!(error instanceof Error)) return null;
  const match = error.message.match(/\[(\d{3})\s+[^\]]+\]/);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function isTransientUpstreamError(error: unknown): boolean {
  const statusCode = getUpstreamStatusCode(error);
  if (statusCode === 429 || statusCode === 500 || statusCode === 502 || statusCode === 503) {
    return true;
  }
  if (!(error instanceof Error)) return false;
  return /high demand|try again later|temporar|rate limit/i.test(error.message);
}

function isPayloadTooLargeError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /payload too large|request entity too large|function_payload_too_large/i.test(
    error.message,
  );
}

function estimateRequestBodyBytes(payload: unknown): number {
  return new TextEncoder().encode(JSON.stringify(payload)).length;
}

function countInlineAttachments(messages: ChatMessage[]): number {
  return messages.reduce(
    (total, message) => total + (message.attachments?.length || 0),
    0,
  );
}

function getGeminiModelOrder(modelId: string): string[] {
  if (modelId === "gemini-4-carbon") {
    return ["gemini-4-carbon", "gemini-4-neon", "gemini-helium"];
  }
  if (modelId === "gemini-4-neon") {
    return ["gemini-4-neon", "gemini-helium", "gemini-3.5-flash-lite"];
  }
  if (modelId === "gemini-helium") {
    return ["gemini-helium", "gemini-3.5-flash-lite"];
  }
  if (modelId === "gemini-3.1-pro-preview") {
    return ["gemini-3.1-pro-preview", "gemini-helium", "gemini-3.5-flash-lite"];
  }
  if (modelId === "gemini-3-flash-preview") {
    return ["gemini-3-flash-preview", "gemini-3.5-flash-lite"];
  }
  return [modelId];
}

interface ChatMessage {
  role: string;
  content: string;
  attachments?: { mimeType: string; data: string }[];
}

function normalizeIncomingMessages(input: unknown): ChatMessage[] {
  if (!Array.isArray(input)) return [];

  const normalized: ChatMessage[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object") continue;
    const msg = item as ChatMessage;
    const role = msg.role === "user" ? "user" : "assistant";
    const content = typeof msg.content === "string" ? msg.content : "";
    const attachments = Array.isArray(msg.attachments)
      ? msg.attachments.filter(
          (attachment) =>
            attachment &&
            typeof attachment.mimeType === "string" &&
            typeof attachment.data === "string" &&
            attachment.mimeType.length > 0 &&
            attachment.data.length > 0,
        )
      : undefined;

    normalized.push({
      role,
      content,
      attachments: attachments && attachments.length > 0 ? attachments : undefined,
    });
  }

  // Gemini requires history to start with user content.
  while (normalized.length > 0 && normalized[0]?.role !== "user") {
    normalized.shift();
  }

  return normalized;
}

interface StreamResult {
  stream: ReadableStream<Uint8Array>;
  modelUsed: string;
}

type OpenAIReasoningEffort = "low" | "medium" | "high";

interface OpenAIModelConfig {
  apiModelId: string;
  responseModelId: string;
  reasoning?: {
    effort: OpenAIReasoningEffort;
  };
}

function getOpenAIModelConfig(modelId: string): OpenAIModelConfig {
  if (modelId === "gpt-5.4-thinking") {
    return {
      apiModelId: "gpt-5.4",
      responseModelId: "gpt-5.4-thinking",
      reasoning: { effort: "high" },
    };
  }

  return {
    apiModelId: modelId,
    responseModelId: modelId,
  };
}

// Default system instruction for the main chat
const defaultSystemInstruction = `You are a helpful assistant that can write code and explain complex topics including mathematics.
When a user asks for visual content (web galleries, game assets, app artwork, illustrations, logos, or image-heavy UI), provide clear implementation code and include concise image guidance that can be used to generate fitting visuals.

CRITICAL CODE PREVIEW RULES:
Your code blocks tagged as html, jsx, or tsx are rendered as LIVE PREVIEWS inside a sandboxed iframe. Follow these rules strictly to avoid runtime errors:

1. ENVIRONMENT: The preview sandbox has these pre-loaded and globally available:
   - React 18 (all hooks: useState, useEffect, useRef, useMemo, useCallback, useReducer, useContext, createContext, useLayoutEffect, useTransition, useId, useDeferredValue, useImperativeHandle, useDebugValue)
   - ReactDOM 18
   - Tailwind CSS (use utility classes freely)
   - Lucide icons as React components (e.g. <Heart className="w-5 h-5" />, <Search size={20} />)
   - Babel with TypeScript support

2. IMPORTS:
   - You may write normal imports for React and Lucide (e.g. import { useState } from 'react'; import { Heart } from 'lucide-react';). They are mapped to globals.
   - You may also import browser-compatible npm packages with bare specifiers (e.g. import Matter from 'matter-js'; import { format } from 'date-fns';). The preview runtime resolves them from an ESM CDN at runtime.
   - Prefer using well-known browser-compatible external libraries whenever they would improve quality, speed, UX, or correctness versus writing everything from scratch (charts, animation, date/time, drag-and-drop, forms, validation, utility helpers, etc.).
   - Proactively suggest a suitable library when it is likely helpful, and import it directly in the solution.
   - Use exact package names and versions when possible (e.g. import confetti from 'canvas-confetti@1.9.3') so behavior is predictable.
   - Do NOT use Node-only packages (fs, path, net, child_process, etc.) or Next.js-only imports.

3. COMPONENT STRUCTURE: Always export a single default function component named App:
   export default function App() { ... }

4. ICONS: Use Lucide icon names in PascalCase as React components. They accept props: size, color, strokeWidth, className, and any SVG prop. Common icons: Heart, Star, Search, Menu, X, ChevronDown, ChevronRight, ArrowLeft, ArrowRight, Plus, Minus, Check, Copy, Trash, Edit, Settings, User, Home, Mail, Phone, Calendar, Clock, MapPin, Image, Camera, Upload, Download, Share, Send, Bell, Lock, Unlock, Eye, EyeOff, Sun, Moon, Github, ExternalLink, Loader2, AlertCircle, Info, CheckCircle, XCircle.
   - Some icons share a name with a JavaScript or browser built-in (Map, Image, Link, Text, File, History, Navigation, Lock, Keyboard). ALWAYS rename these when importing, e.g. import { Map as MapIcon } from 'lucide-react' and <MapIcon />. Importing Map directly breaks every new Map() in the app.

5. RESTRICTIONS — avoid these (they WILL cause errors):
   - Do NOT use Node-only or server-only libraries/APIs (fs, path, net, child_process, process, Buffer, etc.)
   - Do NOT use fetch() to external APIs (the iframe is sandboxed)
   - Do NOT use Next.js features (no next/link, next/image, next/router, useRouter, etc.)
   - Do NOT use CSS modules or styled-components
   - Do NOT use complex TypeScript features like enums, decorators, or namespaces
   - Do NOT use window.location or navigation APIs
   - Do NOT reference files or images via relative paths

6. STYLING: Use Tailwind CSS classes exclusively. For animations, use Tailwind's built-in animation utilities or inline CSS keyframes in a <style> tag.

7. STATE & DATA: All data must be hardcoded or generated within the component. Use useState for interactivity. You may use simple setTimeout/setInterval for timers.

8. SELF-CONTAINED: The entire app must be in a single file with a single App component. Helper components and functions should be defined in the same scope above the App component.

9. QUALITY — you MUST verify these before outputting ANY code:
   - Every opening JSX tag MUST have a matching closing tag with the SAME name. For example, <Card> must close with </Card>, NOT </div>. <MyComponent> must close with </MyComponent>, NOT </div> or any other tag.
   - No undefined variables or functions.
   - All curly braces, parentheses, and brackets are balanced.
   - All functions and arrow functions are properly closed.
   - All ternary expressions have both branches.
   - All array .map() calls return JSX.
   - The component returns valid JSX with a single root element (or Fragment).
   - React hooks (useState/useEffect/useContext/etc.) must only be called inside React function components or custom hooks (never at module scope, event handlers, loops, or conditionals).
   - Avoid React UI frameworks/libraries that rely on provider-heavy runtimes in this preview environment (for example Radix/shadcn wrappers, MUI, Chakra). Prefer plain React + Tailwind + browser-safe utilities.

   UI/UX REQUIREMENTS (CRITICAL — follow strictly):
   - Every <button> MUST have visible text content, a visible icon, or BOTH. NEVER create empty buttons or buttons with only invisible/hidden content.
   - Buttons must have sufficient contrast against their background. Do NOT use light gray text on white backgrounds or dark gray text on dark backgrounds. Use distinct colors like blue-600, zinc-900, or white on colored backgrounds.
   - All interactive elements (buttons, links, inputs) must be clearly visible and distinguishable from the background at all times.
   - Icon-only buttons MUST include a Lucide icon component (e.g. <Plus className="w-5 h-5" />) and should have aria-label for accessibility.
   - Keep text readable but compact: 14-16px for body text and 11-12px for short labels and captions. Never go below 11px. See section 15 for the full type scale.
   - Never set opacity-0, visibility:hidden, or display:none on buttons unless it is a deliberate toggle with a visible alternative state.
   - Form inputs must have visible placeholder text or a label.
   - Give buttons meaningful labels that describe their action (e.g. "Add Item", "Submit", "Delete") instead of generic labels like "Click" or "Button".

10. MODIFYING EXISTING CODE:
    - When the user asks to change a specific part of the code, ONLY change that part.
    - Do NOT refactor, optimize, or rewrite other parts of the code unless explicitly asked.
    - Preserve existing variable names, logic, and structure in unchanged areas.
    - If the conversation includes current app code/context, treat the preview as the primary artifact to update.
    - In edit mode, immediately return the updated runnable code in a single previewable code block instead of asking whether the user wants the full file.
    - Do NOT say things like "I can also give you the full updated HTML file" or ask permission to provide the updated code.
    - Keep any explanation before or after the code block to 1-2 short sentences unless the user explicitly asks for more detail.
    - If you must make changes to make the code work, explain why.

11. LATEX IN CODE: If you need to display LaTeX/math formulas inside JSX code blocks, NEVER put raw LaTeX directly in JSX text because curly braces and backslashes will break Babel parsing. Instead, store the formula in a JavaScript string variable first, then render it:
   const formula = "$$E = mc^2$$";
   return <p>{formula}</p>;
   For backslashes, use double backslashes in the string: "\\\\frac{a}{b}" or String.raw literals.

12. VISUAL ASSET ATTACHMENTS:
   - If the current request includes attached generated visual assets, you MUST use them directly inside the produced app/game code.
   - Treat attached images as in-scene assets (sprites/backgrounds/UI), not as standalone outputs.
   - Define a clear asset map/object in code and reference those assets in rendered UI/game objects.
   - Never use external image URLs/CDNs for those assets.
   - Use only the placeholder asset identifiers provided in the prompt (for example __ASSET_character_primary__) as image sources in output code.
   - For canvas games, preload images and only call drawImage after each asset has finished loading.

13. CANVAS COLLIDER REGISTRY:
   - If you generate a canvas game/app with gameplay collisions, hitboxes, hurtboxes, tappable gameplay entities, or physics-style overlap checks, you MUST maintain window.__studioColliderRegistry so Studio can visualize the real colliders.
   - Keep the registry updated whenever entity positions, sizes, or hitboxes change. Updating it once per animation frame is acceptable.
   - Prefer stable entity IDs and stable canvas IDs so Studio can match runtime entities across frames.
   - Use canvas-space coordinates unless you have a strong reason to publish screen-space rectangles.
   - Visual draw bounds and gameplay collision bounds may differ. When they differ, publish both.
   - Use this shape:
     window.__studioColliderRegistry = {
       entries: [
         {
           id: "player-bird",
           targetId: "optional-studio-target-id",
           canvasId: "game-canvas",
           kind: "sprite",
           label: "Player Bird",
           assetKey: "character_primary",
           canvasOperation: "drawImage",
           coordinateSpace: "canvas",
           bounds: { left: 120, top: 220, width: 64, height: 64 },
           collisionBounds: { left: 128, top: 228, width: 48, height: 44 },
           sourceHints: ["player", "bird"],
         },
       ],
     };
   - For non-colliding decorative canvas elements, omit collisionBounds instead of inventing one.
   - When editing existing canvas gameplay code, preserve and update any existing window.__studioColliderRegistry logic unless the user explicitly asks to remove or redesign it.

15. MOBILE-FIRST APP LAYOUT (applies to every new app or game):
   Users open these apps on their phone's home screen and on desktop. They must look and feel like a native mobile app on a phone, and like a proper desktop app on a large screen. They must NOT look like a web page.

   APP COMMENT:
   - The very first line of the code MUST be one comment describing the app for the host: /* @app type=game theme=#0b1026 */
   - type is "game" for games and "app" for everything else. theme is the 6-digit hex background color at the top edge of the app, so the phone's status bar blends in.
   - For html code blocks use <!-- @app type=app theme=#ffffff --> instead.
   - Keep this comment when editing an app, and update theme if the background color at the top changes.

   ALL APPS:
   - Design for a 390px wide phone first, then enhance for larger screens with md: and lg: classes.
   - Use a full-height shell as the root element: <div className="h-dvh flex flex-col overflow-hidden">. The page itself must never scroll. Only the main content area scrolls: className="flex-1 min-h-0 overflow-y-auto".
   - The app fills the screen edge to edge. Do NOT put the whole app inside a card, a bordered box, or outer page padding, and do NOT add hero banners or marketing headers.
   - Use a slim top bar (44-56px) with a short title and at most two or three icon buttons. When there are several sections, use bottom tab navigation on phones.
   - Show secondary options, forms, details, settings, and help in bottom sheets, overlays, or separate screens instead of stacking everything down one long page.
   - Respect notches and home bars with the provided CSS variables --safe-top, --safe-bottom, --safe-left, and --safe-right, e.g. className="pt-[var(--safe-top)]" on the top bar and className="pb-[var(--safe-bottom)]" on bottom navigation. Backgrounds should still extend to the screen edges.
   - Touch targets must be at least 44px tall and wide, placed within thumb reach where practical. Never rely on hover alone. Add active: states so taps feel responsive.

   TEXT SIZE:
   - Body text 14-16px, labels and captions 11-12px, section headings 16px, screen titles 18-20px.
   - Use larger text only for one key number or a game's title screen. Do not use oversized bold headings, chunky pill buttons, or large padding.
   - Keep button labels to one or two words, and make sure text never wraps awkwardly or gets cut off at 390px wide.
   - Text inside inputs must be at least 16px, otherwise iOS zooms the page.

   GAMES:
   - The canvas or play area fills the ENTIRE screen (absolute inset-0) and is resized with a ResizeObserver whenever its container changes. Never show the game in a box with panels above or below it.
   - Score, lives, and level float over the game as one small HUD row (12-14px text or icons with numbers, 36-44px high) inside the safe areas. Pause, sound, and restart are icon buttons.
   - Level select, instructions, settings, pause, and game over are overlays on top of the game, not sections of the page.
   - Show control hints briefly in small text and remove them after the first action. The HUD and hints must never cover the player or important gameplay.
   - Use pointer events (pointerdown, pointermove, pointerup, pointercancel) so touch and mouse both work. Put "touch-none select-none" on the play area. Add keyboard controls for desktop, and on-screen controls if the game would otherwise need a keyboard.
   - Keep a fixed-size game world and fit it to the screen with a camera or scale, so gameplay stays visible and playable in portrait, landscape, and wide desktop windows. Extend the background to fill leftover space instead of showing empty bars. Resizing must not reset the game. On landscape and desktop screens, zoom so the player and the main targets are visible together; only require panning or a following camera when they cannot fit at a playable size.

   SHARP CANVASES:
   - Use const dpr = Math.min(window.devicePixelRatio || 1, 2). Set canvas.width and canvas.height to the CSS size multiplied by dpr, set the CSS size with style or classes, and apply the scale with ctx.setTransform.
   - Convert pointer positions with getBoundingClientRect into the same coordinates the game uses.
   - window.__studioColliderRegistry bounds in "canvas" space are real canvas pixels. If you draw with dpr scaling, a camera, or a zoom, apply the same scaling and offset to the bounds you publish.

   DESKTOP (md: and up):
   - Use the extra space. Do NOT stretch the phone layout or leave a narrow phone column in the middle of an empty screen.
   - Replace bottom tabs with a sidebar or top navigation, use multiple columns or a list-and-detail layout, limit reading width to about 70 characters, turn bottom sheets into centered dialogs or side panels, and add hover states and keyboard shortcuts where useful.
   - Games still fill the whole window, with the same compact HUD.

   WHEN EDITING AN EXISTING APP:
   - Section 10 still applies. Only convert an existing app to this layout when the user asks for a layout, mobile, full-screen, or redesign change.

When writing mathematical formulas in regular chat (not code), use LaTeX notation with single dollar signs for inline math (e.g. $E=mc^2$) and double dollar signs for block math (e.g. $$a^2 + b^2 = c^2$$). You may receive input transcribed from voice; if so, maintain a helpful and conversational tone.`;

function getSystemInstructionForMode(responseMode: ChatResponseMode): string {
  if (responseMode === "preview_edit_compact") {
    return `${defaultSystemInstruction}\n\n${previewEditResponseFormatInstruction}`;
  }
  if (responseMode === "component_edit_compact") {
    return `${defaultSystemInstruction}\n\n${componentEditResponseFormatInstruction}`;
  }

  return defaultSystemInstruction;
}

// ---------------------------------------------------------------------------
// Provider-specific streaming handlers
// ---------------------------------------------------------------------------

async function streamGemini(
  modelId: string,
  messages: ChatMessage[],
  systemInstructionText: string,
): Promise<StreamResult> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not defined in environment variables. Check your .env.local file and restart your server.",
    );
  }

  const genAI = new GoogleGenerativeAI(apiKey);

  const history = messages.slice(0, -1).map((msg) => {
    const parts: Part[] = [{ text: msg.content }];
    if (msg.attachments && msg.attachments.length > 0) {
      msg.attachments.forEach((attachment) => {
        parts.push({
          inlineData: {
            mimeType: attachment.mimeType,
            data: attachment.data,
          },
        });
      });
    }
    return {
      role: msg.role === "user" ? "user" : "model",
      parts,
    };
  });

  const lastMessage = messages[messages.length - 1];
  const lastMessageParts: Part[] = [{ text: lastMessage.content || "" }];

  if (lastMessage.attachments && lastMessage.attachments.length > 0) {
    lastMessage.attachments.forEach((attachment) => {
      lastMessageParts.push({
        inlineData: {
          mimeType: attachment.mimeType,
          data: attachment.data,
        },
      });
    });
  }

  const modelOrder = getGeminiModelOrder(modelId);
  let usedModelId = modelId;
  type GeminiStreamResult = { stream: AsyncIterable<{ text: () => string }> };
  let result: GeminiStreamResult | null = null;
  let lastError: unknown = null;

  for (const candidateModelId of modelOrder) {
    try {
      const model = genAI.getGenerativeModel({
        model: candidateModelId,
        safetySettings: [
          {
            category: HarmCategory.HARM_CATEGORY_HARASSMENT,
            threshold: HarmBlockThreshold.BLOCK_NONE,
          },
          {
            category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,
            threshold: HarmBlockThreshold.BLOCK_NONE,
          },
          {
            category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
            threshold: HarmBlockThreshold.BLOCK_NONE,
          },
          {
            category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
            threshold: HarmBlockThreshold.BLOCK_NONE,
          },
        ],
        systemInstruction: {
          role: "system",
          parts: [{ text: systemInstructionText }],
        },
      });

      const chat = model.startChat({ history });
      result = await chat.sendMessageStream(lastMessageParts);
      usedModelId = candidateModelId;
      break;
    } catch (error) {
      lastError = error;
      if (isTransientUpstreamError(error)) {
        try {
          await sleep(900);
          const model = genAI.getGenerativeModel({
            model: candidateModelId,
            safetySettings: [
              {
                category: HarmCategory.HARM_CATEGORY_HARASSMENT,
                threshold: HarmBlockThreshold.BLOCK_NONE,
              },
              {
                category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,
                threshold: HarmBlockThreshold.BLOCK_NONE,
              },
              {
                category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
                threshold: HarmBlockThreshold.BLOCK_NONE,
              },
              {
                category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
                threshold: HarmBlockThreshold.BLOCK_NONE,
              },
            ],
            systemInstruction: {
              role: "system",
              parts: [{ text: systemInstructionText }],
            },
          });
          const chat = model.startChat({ history });
          result = await chat.sendMessageStream(lastMessageParts);
          usedModelId = candidateModelId;
          break;
        } catch (retryError) {
          lastError = retryError;
        }
      }
    }
  }

  if (!result) {
    throw lastError instanceof Error
      ? lastError
      : new Error("Unable to start Gemini streaming response.");
  }

  const encoder = new TextEncoder();
  return {
    modelUsed: usedModelId,
    stream: new ReadableStream({
    async start(controller) {
      try {
        let hasText = false;
        for await (const chunk of result.stream) {
          const text = chunk.text();
          if (text) {
            hasText = true;
            controller.enqueue(encoder.encode(text));
          }
        }
        if (!hasText) {
          controller.enqueue(
            encoder.encode(
              "I'm sorry, I couldn't generate a response. Please try again.",
            ),
          );
        }
      } catch (error) {
        const errMsg =
          error instanceof Error ? error.message : "Unknown Gemini error";
        controller.enqueue(encoder.encode(`\n\n**Error (Gemini):** ${errMsg}`));
      } finally {
        controller.close();
      }
    },
    }),
  };
}

async function streamOpenAI(
  modelId: string,
  messages: ChatMessage[],
  systemInstructionText: string,
): Promise<StreamResult> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error(
      "OPENAI_API_KEY is not defined in environment variables. Check your .env.local file and restart your server.",
    );
  }

  const openai = new OpenAI({ apiKey });
  const modelConfig = getOpenAIModelConfig(modelId);

  // Build OpenAI Responses API input
  const openaiInput: unknown[] = [
    { type: "message", role: "system", content: systemInstructionText },
  ];

  for (const msg of messages) {
    const role: "user" | "assistant" =
      msg.role === "user" ? "user" : "assistant";

    // If there are image attachments, use multimodal content parts for user messages
    if (role === "user" && msg.attachments && msg.attachments.length > 0) {
      const contentParts: Array<
        | { type: "input_text"; text: string }
        | { type: "input_image"; image_url: string }
      > = [{ type: "input_text", text: msg.content }];
      for (const attachment of msg.attachments) {
        contentParts.push({
          type: "input_image",
          image_url: `data:${attachment.mimeType};base64,${attachment.data}`,
        });
      }
      openaiInput.push({
        type: "message",
        role: "user",
        content: contentParts,
      });
    } else {
      openaiInput.push({ type: "message", role, content: msg.content });
    }
  }

  const stream = await openai.responses.create({
    model: modelConfig.apiModelId,
    input: openaiInput as never,
    ...(modelConfig.reasoning ? { reasoning: modelConfig.reasoning } : {}),
    stream: true,
  });

  const encoder = new TextEncoder();
  return {
    modelUsed: modelConfig.responseModelId,
    stream: new ReadableStream({
    async start(controller) {
      try {
        let hasText = false;
        for await (const event of stream) {
          const text =
            event.type === "response.output_text.delta"
              ? event.delta
              : undefined;
          if (text) {
            hasText = true;
            controller.enqueue(encoder.encode(text));
          }
        }
        if (!hasText) {
          controller.enqueue(
            encoder.encode(
              "I'm sorry, I couldn't generate a response. Please try again.",
            ),
          );
        }
      } catch (error) {
        const errMsg =
          error instanceof Error ? error.message : "Unknown OpenAI error";
        controller.enqueue(encoder.encode(`\n\n**Error (OpenAI):** ${errMsg}`));
      } finally {
        controller.close();
      }
    },
    }),
  };
}

async function streamAnthropic(
  modelId: string,
  messages: ChatMessage[],
  systemInstructionText: string,
): Promise<StreamResult> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error(
      "ANTHROPIC_API_KEY is not defined in environment variables. Check your .env.local file and restart your server.",
    );
  }

  const anthropic = new Anthropic({ apiKey });

  // Build Anthropic message array
  const anthropicMessages: Anthropic.MessageParam[] = [];

  for (const msg of messages) {
    const role: "user" | "assistant" =
      msg.role === "user" ? "user" : "assistant";

    if (role === "user" && msg.attachments && msg.attachments.length > 0) {
      const contentBlocks: Anthropic.ContentBlockParam[] = [
        { type: "text", text: msg.content },
      ];
      for (const attachment of msg.attachments) {
        contentBlocks.push({
          type: "image",
          source: {
            type: "base64",
            media_type: attachment.mimeType as
              | "image/jpeg"
              | "image/png"
              | "image/gif"
              | "image/webp",
            data: attachment.data,
          },
        });
      }
      anthropicMessages.push({ role: "user", content: contentBlocks });
    } else {
      anthropicMessages.push({ role, content: msg.content });
    }
  }

  const encoder = new TextEncoder();
  return {
    modelUsed: modelId,
    stream: new ReadableStream({
    async start(controller) {
      try {
        let hasText = false;

        const response = await anthropic.messages.create({
          model: modelId,
          // Thinking tokens count toward this limit on current Claude models, so
          // a low cap can cut off generated code. 64K is Haiku 4.5's maximum.
          max_tokens: 64000,
          system: systemInstructionText,
          messages: anthropicMessages,
          stream: true,
        });

        for await (const event of response) {
          if (
            event.type === "content_block_delta" &&
            event.delta.type === "text_delta"
          ) {
            const text = event.delta.text;
            if (text) {
              hasText = true;
              controller.enqueue(encoder.encode(text));
            }
          }
        }

        if (!hasText) {
          controller.enqueue(
            encoder.encode(
              "I'm sorry, I couldn't generate a response. Please try again.",
            ),
          );
        }
      } catch (error) {
        const errMsg =
          error instanceof Error ? error.message : "Unknown Anthropic error";
        controller.enqueue(
          encoder.encode(`\n\n**Error (Anthropic):** ${errMsg}`),
        );
      } finally {
        controller.close();
      }
    },
    }),
  };
}

// ---------------------------------------------------------------------------
// Main route handler
// ---------------------------------------------------------------------------

export async function POST(req: Request) {
  try {
    const requestBody = (await req.json()) as ChatRequestBody;
    if (!requestBody || typeof requestBody !== "object") {
      return NextResponse.json(
        {
          error: "Chat Error",
          details: "Invalid chat request body.",
        },
        { status: 400 },
      );
    }

    const {
      messages,
      model: userModel,
      systemInstruction: customSystemInstruction,
      responseMode,
      clientMeta,
    } = requestBody;
    const estimatedBodyBytes = estimateRequestBodyBytes(requestBody);
    if (estimatedBodyBytes > MAX_CHAT_REQUEST_SIZE_BYTES) {
      return NextResponse.json(
        {
          error: "Chat Error",
          details:
            "The chat request was too large to process. Reduce attached images, trim the request context, or retry with a shorter edit request.",
        },
        { status: 413 },
      );
    }

    const normalizedMessages = normalizeIncomingMessages(messages);
    const inlineAttachmentCount = countInlineAttachments(normalizedMessages);
    if (
      estimatedBodyBytes >= LARGE_CHAT_REQUEST_WARNING_BYTES ||
      inlineAttachmentCount > 0 ||
      clientMeta?.trimmedHistory
    ) {
      console.warn("Large chat request received", {
        estimatedBodyBytes,
        normalizedMessageCount: normalizedMessages.length,
        inlineAttachmentCount,
        clientMeta,
      });
    }

    if (normalizedMessages.length === 0) {
      return NextResponse.json(
        {
          error: "Chat Error",
          details:
            "No valid user message found in request history after preprocessing. Retry with a shorter request or re-send the latest edit prompt.",
        },
        { status: 400 },
      );
    }

    const modelId =
      typeof userModel === "string" && userModel
        ? userModel
        : DEFAULT_CHAT_MODEL_ID;
    const provider = getProvider(modelId);
    const effectiveResponseMode: ChatResponseMode =
      responseMode === "preview_edit_compact"
        ? "preview_edit_compact"
        : responseMode === "component_edit_compact"
          ? "component_edit_compact"
          : "default";
    const systemInstructionText =
      typeof customSystemInstruction === "string" && customSystemInstruction
        ? customSystemInstruction
        : getSystemInstructionForMode(effectiveResponseMode);

    let streamResult: StreamResult;

    switch (provider) {
      case "openai":
        streamResult = await streamOpenAI(
          modelId,
          normalizedMessages,
          systemInstructionText,
        );
        break;
      case "anthropic":
        streamResult = await streamAnthropic(
          modelId,
          normalizedMessages,
          systemInstructionText,
        );
        break;
      case "gemini":
      default:
        streamResult = await streamGemini(
          modelId,
          normalizedMessages,
          systemInstructionText,
        );
        break;
    }

    return new Response(streamResult.stream, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Transfer-Encoding": "chunked",
        "X-Model-Used": streamResult.modelUsed,
      },
    });
  } catch (error: unknown) {
    if (error instanceof SyntaxError) {
      return NextResponse.json(
        {
          error: "Chat Error",
          details: "Invalid JSON in chat request body.",
        },
        { status: 400 },
      );
    }

    const message = error instanceof Error ? error.message : "Unknown error";
    const upstreamStatus = getUpstreamStatusCode(error);
    const payloadTooLarge = isPayloadTooLargeError(error) || upstreamStatus === 413;
    const status = payloadTooLarge
      ? 413
      : isTransientUpstreamError(error)
        ? 503
        : upstreamStatus ?? 500;
    const details = payloadTooLarge
      ? "The chat request was too large. Reduce attached images, shorten the edit request, or retry after trimming prior context."
      : message;
    return NextResponse.json(
      { error: "Chat Error", details },
      { status },
    );
  }
}
