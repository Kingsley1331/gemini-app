// Shared foundation for the HTML documents that generated apps run in: the
// viewport tag, mobile-friendly base CSS, and the "@app" comment that generated
// code uses to describe itself to the host page.

export type AppType = "app" | "game";

export interface AppMeta {
  type: AppType;
  /** Validated hex color, or null when the app doesn't declare one. */
  theme: string | null;
}

const HEX_COLOR_REGEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

export function normalizeThemeColor(value: string | null | undefined): string | null {
  const trimmed = (value || "").trim();
  return HEX_COLOR_REGEX.test(trimmed) ? trimmed.toLowerCase() : null;
}

/** Reads the leading `@app type=game theme=#0b1026` comment, if there is one. */
export function parseAppMeta(code: string): AppMeta {
  const comment = code.slice(0, 1000).match(/@app[ \t]+([^\r\n]*)/)?.[1] || "";
  return {
    type: /\btype=game\b/.test(comment) ? "game" : "app",
    theme: normalizeThemeColor(comment.match(/\btheme=(#[0-9a-f]+)/i)?.[1]),
  };
}

/** Whether the app lays itself out around notches and home bars. */
export function handlesSafeAreas(code: string): boolean {
  return /--safe-(?:top|bottom|left|right)\b|safe-area-inset-/.test(code);
}

/**
 * Apps that don't handle safe areas must not be drawn under a notch, so only
 * the ones that do get edge-to-edge rendering.
 */
export function getAppViewportTag(code: string): string {
  const cover = handlesSafeAreas(code) ? ", viewport-fit=cover" : "";
  return `<meta name="viewport" content="width=device-width, initial-scale=1${cover}" />`;
}

// Behavior only, so it is safe to add to apps that bring their own styling.
// The host page overrides the --safe-* variables when the app is in an iframe,
// because env() isn't reliably available there.
const APP_BEHAVIOR_CSS = `
      :root {
        --safe-top: env(safe-area-inset-top, 0px);
        --safe-right: env(safe-area-inset-right, 0px);
        --safe-bottom: env(safe-area-inset-bottom, 0px);
        --safe-left: env(safe-area-inset-left, 0px);
      }
      html {
        -webkit-text-size-adjust: 100%;
        text-size-adjust: 100%;
        -webkit-tap-highlight-color: transparent;
      }
      html, body { overscroll-behavior: none; }
      @media (pointer: coarse) {
        /* iOS zooms the page when a focused field is smaller than 16px. */
        html input, html select, html textarea { font-size: 16px; }
        input.text-xs, input.text-sm,
        select.text-xs, select.text-sm,
        textarea.text-xs, textarea.text-sm { font-size: 16px !important; }
        * { scrollbar-width: none; }
        ::-webkit-scrollbar { display: none; }
      }`;

/** Base CSS for raw HTML apps. */
export const HTML_APP_CSS = APP_BEHAVIOR_CSS;

/** Base CSS for React apps rendered into #root. */
export const REACT_APP_CSS = `${APP_BEHAVIOR_CSS}
      body {
        margin: 0;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        background-color: white;
        color: #18181b;
      }
      #root { padding: 0; min-height: 100vh; min-height: 100dvh; }
      @media (pointer: fine) {
        ::-webkit-scrollbar { width: 8px; height: 8px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: #8888; border-radius: 4px; }
        ::-webkit-scrollbar-thumb:hover { background: #888; }
      }`;

/**
 * Adds the mobile foundation to a raw HTML app. The base CSS goes at the start
 * of <head> so the app's own styles still win. `extraHead` goes at the end.
 */
export function wrapHtmlApp(html: string, extraHead = ""): string {
  const viewport = /<meta[^>]+name\s*=\s*["']?viewport/i.test(html)
    ? ""
    : getAppViewportTag(html);
  const start = `${viewport}<style data-app-shell>${HTML_APP_CSS}</style>`;

  const headOpen = /<head(?:\s[^>]*)?>/i;
  if (headOpen.test(html)) {
    const withStart = html.replace(headOpen, (tag) => `${tag}${start}`);
    if (!extraHead) return withStart;
    return /<\/head>/i.test(withStart)
      ? withStart.replace(/<\/head>/i, (tag) => `${extraHead}${tag}`)
      : withStart.replace(headOpen, (tag) => `${tag}${extraHead}`);
  }

  const head = `<head><meta charset="UTF-8" />${start}${extraHead}</head>`;
  const htmlOpen = /<html(?:\s[^>]*)?>/i;
  if (htmlOpen.test(html)) {
    return html.replace(htmlOpen, (tag) => `${tag}${head}`);
  }
  // <body> and <!DOCTYPE> tags inside a fragment are merged by the HTML parser.
  return `<!DOCTYPE html><html lang="en">${head}<body>${html}</body></html>`;
}
