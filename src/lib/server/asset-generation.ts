import { GoogleGenerativeAI } from "@google/generative-ai";
import sharp from "sharp";

type InlineDataResponse = {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        thought?: boolean;
        inlineData?: {
          data?: string;
          mimeType?: string;
        };
      }>;
    };
  }>;
};

const PRESERVABLE_RASTER_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

const NANO_BANANA_3_MODEL = "gemini-nano-banana-3";
const SVG_MODEL = "gemini-3.5-flash-lite";

const TRANSPARENT_BACKGROUND_MIME_TYPE = "image/png";
const DEFAULT_SOLID_BACKGROUND_COLOR = "#ffffff";

export type RasterBackgroundMode = "transparent" | "original" | "solid";

type RasterOutputOptions = {
  outputMimeType?: string;
  backgroundMode?: RasterBackgroundMode;
  backgroundColor?: string;
};

function supportsTransparency(mimeType: string | null | undefined): boolean {
  return mimeType === "image/png" || mimeType === "image/webp";
}

function extractInlineData(response: InlineDataResponse): { data: string; mimeType: string } | null {
  const candidates = response.candidates || [];
  for (const candidate of candidates) {
    const parts = candidate.content?.parts || [];
    for (const part of parts) {
      if (part.thought) continue; // interim draft image, not the final output
      if (part.inlineData?.data && part.inlineData?.mimeType) {
        return {
          data: part.inlineData.data,
          mimeType: part.inlineData.mimeType,
        };
      }
    }
  }
  return null;
}

function supportsNativeTransparency(modelName: string): boolean {
  return modelName === NANO_BANANA_3_MODEL;
}

async function generateImageWithParts(
  genAI: GoogleGenerativeAI,
  modelName: string,
  parts: Array<
    | { text: string }
    | {
        inlineData: {
          data: string;
          mimeType: string;
        };
      }
  >,
  options: { transparentBackground: boolean },
) {
  const useNativeTransparency =
    options.transparentBackground && supportsNativeTransparency(modelName);
  const model = genAI.getGenerativeModel({ model: modelName });
  const result = await model.generateContent({
    contents: [{ role: "user", parts }],
    generationConfig: {
      // @ts-expect-error - Official multimodal generation modality
      responseModalities: ["IMAGE"],
      ...(useNativeTransparency
        ? { imageConfig: { background: "TRANSPARENT" } }
        : {}),
    },
  });

  const response = await result.response;
  const inlineData = extractInlineData(response);
  if (!inlineData) {
    throw new Error(`No image data returned from model ${modelName}`);
  }

  return {
    data: inlineData.data,
    mimeType: inlineData.mimeType,
    imageUrl: `data:${inlineData.mimeType};base64,${inlineData.data}`,
    model: modelName,
  };
}

function normalizeRasterMimeType(mimeType: string | undefined): string | null {
  const normalized = (mimeType || "").trim().toLowerCase();
  if (normalized === "image/jpg") return "image/jpeg";
  return PRESERVABLE_RASTER_MIME_TYPES.has(normalized) ? normalized : null;
}

function normalizeBackgroundMode(backgroundMode: string | undefined): RasterBackgroundMode {
  switch ((backgroundMode || "").trim().toLowerCase()) {
    case "transparent":
      return "transparent";
    case "solid":
      return "solid";
    default:
      return "original";
  }
}

function normalizeBackgroundColor(backgroundColor: string | undefined): string {
  const normalized = (backgroundColor || "").trim();
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(normalized)
    ? normalized
    : DEFAULT_SOLID_BACKGROUND_COLOR;
}

async function encodeRasterToTargetMimeType(
  base64Data: string,
  targetMimeType: string,
  options?: { flattenBackgroundColor?: string },
): Promise<{ data: string; mimeType: string; imageUrl: string }> {
  const normalizedTargetMimeType = normalizeRasterMimeType(targetMimeType);
  if (!normalizedTargetMimeType) {
    throw new Error(`Unsupported raster output mime type: ${targetMimeType}`);
  }

  const input = Buffer.from(base64Data, "base64");
  let pipeline = sharp(input, { failOn: "none" }).rotate();

  switch (normalizedTargetMimeType) {
    case "image/png":
      if (options?.flattenBackgroundColor) {
        pipeline = pipeline.flatten({ background: options.flattenBackgroundColor });
      }
      pipeline = pipeline.png();
      break;
    case "image/webp":
      if (options?.flattenBackgroundColor) {
        pipeline = pipeline.flatten({ background: options.flattenBackgroundColor });
      }
      pipeline = pipeline.webp();
      break;
    case "image/jpeg":
      pipeline = pipeline
        .flatten({ background: options?.flattenBackgroundColor || DEFAULT_SOLID_BACKGROUND_COLOR })
        .jpeg({ quality: 92 });
      break;
    default:
      throw new Error(`Unsupported raster output mime type: ${targetMimeType}`);
  }

  const output = await pipeline.toBuffer();
  const data = output.toString("base64");
  return {
    data,
    mimeType: normalizedTargetMimeType,
    imageUrl: `data:${normalizedTargetMimeType};base64,${data}`,
  };
}

function estimateSaturation(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === 0) return 0;
  return (max - min) / max;
}

async function imageHasTransparentPixels(base64Data: string): Promise<boolean> {
  const input = Buffer.from(base64Data, "base64");
  const { data, info } = await sharp(input)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  for (let index = 3; index < data.length; index += info.channels) {
    if ((data[index] ?? 255) < 250) {
      return true;
    }
  }

  return false;
}

function mimeTypeToExtension(mimeType: string): string {
  switch (normalizeRasterMimeType(mimeType) || mimeType) {
    case "image/jpeg":
      return "jpg";
    case "image/webp":
      return "webp";
    default:
      return "png";
  }
}

async function removeBackgroundWithDedicatedService(
  base64Data: string,
  mimeType: string,
): Promise<string> {
  const apiKey = process.env.REMOVE_BG_API_KEY;
  if (!apiKey) {
    throw new Error("REMOVE_BG_API_KEY is not configured.");
  }

  console.log("[asset-generation] calling remove.bg background removal", {
    mimeType,
    inputBytes: Buffer.from(base64Data, "base64").length,
  });

  const typedInput = new Blob([Buffer.from(base64Data, "base64")], {
    type: mimeType || TRANSPARENT_BACKGROUND_MIME_TYPE,
  });
  const formData = new FormData();
  formData.set("size", "auto");
  formData.set("format", "png");
  formData.set(
    "image_file",
    typedInput,
    `generated.${mimeTypeToExtension(mimeType || TRANSPARENT_BACKGROUND_MIME_TYPE)}`,
  );

  const response = await fetch("https://api.remove.bg/v1.0/removebg", {
    method: "POST",
    headers: {
      "X-Api-Key": apiKey,
    },
    body: formData,
  });

  if (!response.ok) {
    const details = await response.text();
    throw new Error(
      `remove.bg background removal failed (${response.status} ${response.statusText}): ${details}`,
    );
  }

  const resultBuffer = Buffer.from(await response.arrayBuffer());
  return resultBuffer.toString("base64");
}

async function restoreTransparentBackground(base64Data: string): Promise<string> {
  const input = Buffer.from(base64Data, "base64");
  const { data, info } = await sharp(input)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  const channels = info.channels;
  const pixelCount = width * height;
  const visited = new Uint8Array(pixelCount);
  const queue = new Uint32Array(pixelCount);
  let head = 0;
  let tail = 0;

  const samplePoints: Array<[number, number]> = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
    [Math.floor(width / 2), 0],
    [Math.floor(width / 2), height - 1],
    [0, Math.floor(height / 2)],
    [width - 1, Math.floor(height / 2)],
  ];

  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  let sampleCount = 0;
  for (const [x, y] of samplePoints) {
    const idx = (y * width + x) * channels;
    bgR += data[idx] ?? 0;
    bgG += data[idx + 1] ?? 0;
    bgB += data[idx + 2] ?? 0;
    sampleCount += 1;
  }
  bgR /= sampleCount;
  bgG /= sampleCount;
  bgB /= sampleCount;

  const isBackgroundPixel = (x: number, y: number) => {
    const idx = (y * width + x) * channels;
    const r = data[idx] ?? 0;
    const g = data[idx + 1] ?? 0;
    const b = data[idx + 2] ?? 0;
    const a = data[idx + 3] ?? 255;
    if (a <= 8) return true;

    const saturation = estimateSaturation(r, g, b);
    const dr = Math.abs(r - bgR);
    const dg = Math.abs(g - bgG);
    const db = Math.abs(b - bgB);
    const closeToBg = dr < 36 && dg < 36 && db < 36;
    const nearNeutral = saturation < 0.2;
    return closeToBg && nearNeutral;
  };

  const push = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const p = y * width + x;
    if (visited[p]) return;
    visited[p] = 1;
    queue[tail++] = p;
  };

  for (let x = 0; x < width; x += 1) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 1; y < height - 1; y += 1) {
    push(0, y);
    push(width - 1, y);
  }

  while (head < tail) {
    const p = queue[head++];
    const x = p % width;
    const y = Math.floor(p / width);
    if (!isBackgroundPixel(x, y)) continue;

    const idx = p * channels + 3;
    data[idx] = 0;

    push(x + 1, y);
    push(x - 1, y);
    push(x, y + 1);
    push(x, y - 1);
  }

  const normalized = await sharp(data, {
    raw: { width, height, channels },
  })
    .png()
    .toBuffer();

  return normalized.toString("base64");
}

async function ensureTransparentPng(
  base64Data: string,
  mimeType: string,
): Promise<{
  data: string;
  mimeType: string;
  imageUrl: string;
}> {
  if (await imageHasTransparentPixels(base64Data)) {
    return encodeRasterToTargetMimeType(base64Data, TRANSPARENT_BACKGROUND_MIME_TYPE);
  }

  try {
    const removed = await removeBackgroundWithDedicatedService(base64Data, mimeType);
    if (await imageHasTransparentPixels(removed)) {
      return encodeRasterToTargetMimeType(removed, TRANSPARENT_BACKGROUND_MIME_TYPE);
    }
  } catch (error) {
    console.warn("[asset-generation] dedicated background removal failed, using fallback", error);
  }

  const heuristicResult = await restoreTransparentBackground(base64Data);
  if (await imageHasTransparentPixels(heuristicResult)) {
    return encodeRasterToTargetMimeType(heuristicResult, TRANSPARENT_BACKGROUND_MIME_TYPE);
  }

  throw new Error("Transparent PNG requested, but the generated image could not be isolated.");
}

async function finalizeRasterOutput(
  source: { data: string; mimeType: string; imageUrl: string },
  options: RasterOutputOptions,
) {
  const backgroundMode = normalizeBackgroundMode(options.backgroundMode);
  const backgroundColor = normalizeBackgroundColor(options.backgroundColor);
  const targetMimeType =
    backgroundMode === "transparent"
      ? TRANSPARENT_BACKGROUND_MIME_TYPE
      : normalizeRasterMimeType(options.outputMimeType) ||
        normalizeRasterMimeType(source.mimeType);

  if (backgroundMode === "transparent") {
    return ensureTransparentPng(source.data, source.mimeType);
  }

  if (!targetMimeType) {
    return source;
  }

  return encodeRasterToTargetMimeType(source.data, targetMimeType, {
    flattenBackgroundColor: backgroundMode === "solid" ? backgroundColor : undefined,
  });
}

function getImageModelOrder(pro: boolean): string[] {
  return pro
    ? [NANO_BANANA_3_MODEL, "gemini-3-pro-image"]
    : ["gemini-3.1-flash-lite-image", NANO_BANANA_3_MODEL];
}

function getGenAI(apiKey: string): GoogleGenerativeAI {
  return new GoogleGenerativeAI(apiKey);
}

export async function generateRasterAsset(options: {
  apiKey: string;
  prompt: string;
  rolePrompt?: string;
  pro?: boolean;
  outputMimeType?: string;
  backgroundMode?: RasterBackgroundMode;
  backgroundColor?: string;
}) {
  const genAI = getGenAI(options.apiKey);
  const backgroundMode = normalizeBackgroundMode(options.backgroundMode);
  const requestedOutputMimeType =
    backgroundMode === "transparent"
      ? TRANSPARENT_BACKGROUND_MIME_TYPE
      : normalizeRasterMimeType(options.outputMimeType) || undefined;
  const backgroundColor = normalizeBackgroundColor(options.backgroundColor);
  const buildPrompt = (modelName: string) => [
    "Create a polished application asset.",
    options.rolePrompt ? `Asset role in the app: ${options.rolePrompt}` : "",
    requestedOutputMimeType ? `Return the final asset as ${requestedOutputMimeType}.` : "",
    backgroundMode === "transparent"
      ? supportsNativeTransparency(modelName)
        ? "Use a single subject isolated on a transparent background. Do not bake a checkerboard pattern into the image."
        : "Use a single isolated subject on a simple clean background that can be removed precisely. Do not bake a checkerboard pattern into the image."
      : "",
    backgroundMode === "solid"
      ? `Use a solid ${backgroundColor} background behind the subject.`
      : "",
    options.prompt,
  ]
    .filter(Boolean)
    .join("\n\n");

  let lastError: string | null = null;
  for (const modelName of getImageModelOrder(Boolean(options.pro))) {
    try {
      const generated = await generateImageWithParts(
        genAI,
        modelName,
        [{ text: buildPrompt(modelName) }],
        { transparentBackground: backgroundMode === "transparent" },
      );
      const normalized = await finalizeRasterOutput(generated, {
        outputMimeType: requestedOutputMimeType,
        backgroundMode,
        backgroundColor,
      });
      return {
        ...normalized,
        model: generated.model,
      };
    } catch (error: unknown) {
      lastError = error instanceof Error ? error.message : "Unknown error";
    }
  }

  throw new Error(lastError || "Unable to generate image asset.");
}

export async function editRasterAsset(options: {
  apiKey: string;
  mimeType: string;
  data: string;
  prompt: string;
  rolePrompt?: string;
  displayName?: string;
  pro?: boolean;
  outputMimeType?: string;
  backgroundMode?: RasterBackgroundMode;
  backgroundColor?: string;
}) {
  const genAI = getGenAI(options.apiKey);
  const backgroundMode =
    normalizeBackgroundMode(options.backgroundMode);
  const requestedOutputMimeType =
    backgroundMode === "transparent"
      ? TRANSPARENT_BACKGROUND_MIME_TYPE
      : normalizeRasterMimeType(options.outputMimeType || options.mimeType) ||
        normalizeRasterMimeType(options.mimeType);
  const preserveTransparency =
    supportsTransparency(requestedOutputMimeType) &&
    (await imageHasTransparentPixels(options.data));
  const effectiveBackgroundMode =
    backgroundMode === "transparent" || preserveTransparency
      ? "transparent"
      : backgroundMode;
  const backgroundColor = normalizeBackgroundColor(options.backgroundColor);
  const instruction = [
    "Edit this existing application asset based on the requested changes.",
    options.displayName ? `Asset name: ${options.displayName}` : "",
    options.rolePrompt ? `Asset role in the app: ${options.rolePrompt}` : "",
    `Requested changes: ${options.prompt}`,
    requestedOutputMimeType
      ? `Preserve the original file type and return the final asset as ${requestedOutputMimeType}.`
      : "",
    preserveTransparency
      ? "Preserve the transparent background. Keep previously transparent regions transparent, and do not replace them with white or any solid-color matte."
      : "",
    effectiveBackgroundMode === "solid"
      ? `Use a solid ${backgroundColor} background behind the subject.`
      : "",
    "Return only the updated image.",
  ]
    .filter(Boolean)
    .join("\n\n");

  let lastError: string | null = null;
  for (const modelName of getImageModelOrder(Boolean(options.pro))) {
    try {
      const generated = await generateImageWithParts(genAI, modelName, [
        { text: instruction },
        {
          inlineData: {
            mimeType: options.mimeType,
            data: options.data,
          },
        },
      ], { transparentBackground: effectiveBackgroundMode === "transparent" });
      const targetMimeType =
        requestedOutputMimeType ||
        normalizeRasterMimeType(generated.mimeType);
      if (!targetMimeType) {
        return generated;
      }

      let normalizedSourceData = generated.data;
      if (preserveTransparency && !(await imageHasTransparentPixels(generated.data))) {
        normalizedSourceData = await restoreTransparentBackground(generated.data);
      }

      const normalized = await finalizeRasterOutput(
        {
          data: normalizedSourceData,
          mimeType: generated.mimeType,
          imageUrl: generated.imageUrl,
        },
        {
          outputMimeType: targetMimeType || undefined,
          backgroundMode: effectiveBackgroundMode,
          backgroundColor,
        },
      );
      return {
        ...normalized,
        model: generated.model,
      };
    } catch (error: unknown) {
      lastError = error instanceof Error ? error.message : "Unknown error";
    }
  }

  throw new Error(lastError || "Unable to edit image asset.");
}

function stripCodeFences(text: string): string {
  return text
    .replace(/^```(?:svg|xml)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

function extractSvgMarkup(text: string): string {
  const cleaned = stripCodeFences(text);
  const match = cleaned.match(/<svg[\s\S]*<\/svg>/i);
  return (match?.[0] || cleaned).trim();
}

function validateSvgMarkup(svg: string): string {
  const normalized = svg.trim();
  if (!/^<svg[\s>]/i.test(normalized) || !/<\/svg>\s*$/i.test(normalized)) {
    throw new Error("Generated response did not contain valid SVG markup.");
  }
  if (/<script[\s>]/i.test(normalized)) {
    throw new Error("Generated SVG contained a script tag.");
  }
  if (/\son\w+\s*=/i.test(normalized)) {
    throw new Error("Generated SVG contained inline event handlers.");
  }
  return normalized;
}

async function generateSvgText(prompt: string, apiKey: string): Promise<string> {
  const genAI = getGenAI(apiKey);
  const model = genAI.getGenerativeModel({ model: SVG_MODEL });
  const result = await model.generateContent({
    contents: [{ role: "user", parts: [{ text: prompt }] }],
  });
  const response = await result.response;
  return validateSvgMarkup(extractSvgMarkup(response.text()));
}

export async function createSvgAsset(options: {
  apiKey: string;
  prompt: string;
  rolePrompt?: string;
}) {
  const svgText = await generateSvgText(
    [
      "Create an SVG asset for an application UI.",
      options.rolePrompt ? `Asset role in the app: ${options.rolePrompt}` : "",
      `Visual request: ${options.prompt}`,
      "Return only valid SVG markup with a root <svg> element.",
      "Do not wrap the SVG in markdown fences.",
    ]
      .filter(Boolean)
      .join("\n\n"),
    options.apiKey,
  );

  return {
    svgText,
    mimeType: "image/svg+xml",
    data: Buffer.from(svgText, "utf8").toString("base64"),
    imageUrl: `data:image/svg+xml;base64,${Buffer.from(svgText, "utf8").toString("base64")}`,
    model: SVG_MODEL,
  };
}

export async function editSvgAsset(options: {
  apiKey: string;
  svgText: string;
  prompt: string;
  rolePrompt?: string;
  displayName?: string;
}) {
  const nextSvgText = await generateSvgText(
    [
      "Edit the following SVG asset while preserving it as valid SVG markup.",
      options.displayName ? `Asset name: ${options.displayName}` : "",
      options.rolePrompt ? `Asset role in the app: ${options.rolePrompt}` : "",
      `Requested changes: ${options.prompt}`,
      "Return only the updated SVG markup.",
      "<svg_source>",
      options.svgText,
      "</svg_source>",
    ]
      .filter(Boolean)
      .join("\n\n"),
    options.apiKey,
  );

  return {
    svgText: nextSvgText,
    mimeType: "image/svg+xml",
    data: Buffer.from(nextSvgText, "utf8").toString("base64"),
    imageUrl: `data:image/svg+xml;base64,${Buffer.from(nextSvgText, "utf8").toString("base64")}`,
    model: SVG_MODEL,
  };
}
