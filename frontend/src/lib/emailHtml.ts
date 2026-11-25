/**
 * Email bodies come in two formats: HTML from the rich editor, and the older plain text.
 * Mirrors backend/src/services/emailHtml.js.
 */

const HTML_BODY_RE = /^\s*<(p|h[1-6]|div|ul|ol|blockquote|img|a|hr|table)\b/i;

export const isHtmlBody = (body: string | null | undefined) => HTML_BODY_RE.test(body ?? "");

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Plain text -> editor HTML: blank lines start a new paragraph, single line breaks are kept. */
export function textToHtml(text: string): string {
  if (!text.trim()) return "";
  return text
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/** Readable text for previews and template cards. */
export function bodyToText(body: string | null | undefined): string {
  const source = body ?? "";
  if (!isHtmlBody(source)) return source;
  return source
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<img\b[^>]*?alt="([^"]+)"[^>]*>/gi, "[$1]")
    .replace(/<img\b[^>]*>/gi, "[image]")
    .replace(/<li\b[^>]*>/gi, "• ")
    .replace(/<\/(p|h[1-6]|li|blockquote|div)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
