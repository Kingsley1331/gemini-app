// Generated apps sometimes put raw LaTeX such as $\frac{a}{b}$ straight into JSX
// text, where the braces would be parsed as expressions. This wraps that math in
// string expressions, without touching "$" anywhere else in the code.

const TOKEN_REGEX = new RegExp(
  [
    /\/\/[^\n]*|\/\*[\s\S]*?\*\//, // comments
    /`(?:\\[\s\S]|[^`\\])*`/, // template literals
    /\\[\s\S]/, // escapes, e.g. \$ in a regex
    /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')/, // 1: quoted text
    // "${" is an expression, and "$/", "$]" and "$)" appear in regexes, so none of
    // them start math.
    /\$\$(?![{$])([\s\S]*?)\$\$/, // 2: block math
    /\$(?![{/\])])([^$\n]+?)\$(?!\{)/, // 3: inline math
  ]
    .map((part) => part.source)
    .join("|"),
  "g",
);

/** Tells a string literal apart from quotes or apostrophes in JSX text. */
function startsStringLiteral(textBefore: string): boolean {
  const before = textBefore.trimEnd();
  if (/\b(?:return|case|default|in|of|typeof|await|yield|throw|else)$/.test(before)) {
    return true;
  }
  if (before.endsWith("=>")) return true;
  // JSX text puts quotes after words, closing tags or sentence endings.
  return !/[\w>.!)}]$/.test(before);
}

function toStringExpression(math: string): string {
  const escaped = math
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n");
  return `{"${escaped}"}`;
}

export function escapeJsxMath(code: string): string {
  return code.replace(
    TOKEN_REGEX,
    (
      match: string,
      quoted: string | undefined,
      block: string | undefined,
      inline: string | undefined,
      offset: number,
    ) => {
      if (quoted !== undefined) {
        if (startsStringLiteral(code.slice(Math.max(0, offset - 40), offset))) {
          return match;
        }
        // Quotation marks in JSX text: there may still be math between them.
        return match[0] + escapeJsxMath(match.slice(1));
      }
      if (block !== undefined) return toStringExpression(match);
      if (
        inline !== undefined &&
        (/[\\^_]/.test(inline) || /^[A-Za-z]$/.test(inline))
      ) {
        return toStringExpression(match);
      }
      return match;
    },
  );
}
