/**
 * Rich (HTML) email bodies written in the template editor.
 *
 * A body is HTML when it starts with a block tag (<p>, <h1>, <ul> …), which is what the editor
 * produces; anything else is the older plain-text format and keeps working unchanged.
 */
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";

const HTML_BODY_RE = /^\s*<(p|h[1-6]|div|ul|ol|blockquote|img|a|hr|table)\b/i;

export const isHtmlBody = (body) => HTML_BODY_RE.test(String(body ?? ""));

export const escapeHtml = (s) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Removes anything that could run code or load outside content when the email is opened. */
export function sanitizeHtml(html) {
  return String(html ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link|base|svg|math)\b[\s\S]*?(<\/\1\s*>|$)/gi, "")
    .replace(/<\/?(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link|base|svg|math)\b[^>]*>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s+(href|src)\s*=\s*(["']?)\s*(javascript|vbscript|data(?!:image\/(png|jpe?g|gif|webp);base64,)):[^"'\s>]*\2/gi, "");
}

// Email clients ignore <style> blocks, so every element carries its own look.
const TAG_STYLES = {
  h1: "margin:0 0 0.6em;font-size:26px;line-height:1.25;font-weight:700;color:#111",
  h2: "margin:0 0 0.6em;font-size:21px;line-height:1.3;font-weight:700;color:#111",
  h3: "margin:0 0 0.6em;font-size:17px;line-height:1.35;font-weight:700;color:#111",
  p: "margin:0 0 1em",
  ul: "margin:0 0 1em;padding-left:1.4em",
  ol: "margin:0 0 1em;padding-left:1.4em",
  li: "margin:0 0 0.3em",
  blockquote: "margin:0 0 1em;padding:0.2em 0 0.2em 1em;border-left:3px solid #d0d5dd;color:#555",
  a: "color:#0e7c66;text-decoration:underline",
  img: "max-width:100%;height:auto;border:0;display:inline-block",
  hr: "border:0;border-top:1px solid #e4e7ec;margin:1.5em 0",
};

/** Adds the default inline style to each tag, keeping styles set in the editor (colour, alignment). */
export function styleEmailHtml(html) {
  const styled = html.replace(/<(h1|h2|h3|p|ul|ol|li|blockquote|a|img|hr)\b([^>]*?)(\/?)>/gi, (_m, tag, attrs, selfClose) => {
    const base = TAG_STYLES[tag.toLowerCase()];
    const existing = attrs.match(/\sstyle\s*=\s*"([^"]*)"/i);
    const style = existing ? `${base};${existing[1]}` : base;
    const rest = existing ? attrs.replace(existing[0], "") : attrs;
    return `<${tag}${rest} style="${style}"${selfClose}>`;
  });
  // Paragraphs left empty by the editor keep their height; list items need no paragraph gap.
  const filled = styled
    .replace(/(<li\b[^>]*>)\s*<p style="margin:0 0 1em/gi, '$1<p style="margin:0')
    .replace(/(<p\b[^>]*>)\s*(<\/p>)/gi, "$1<br>$2");
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#222">${filled}</div>`;
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };

/** Plain-text version of an HTML body, sent alongside it for clients that don't show HTML. */
export function htmlToText(html) {
  return String(html ?? "")
    .replace(/<li\b([^>]*)>\s*<p\b[^>]*>([\s\S]*?)<\/p>/gi, "<li$1>$2")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<img\b[^>]*?alt="([^"]+)"[^>]*>/gi, "[$1]")
    .replace(/<img\b[^>]*>/gi, "")
    .replace(/<a\b[^>]*?href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, label) => {
      const text = label.replace(/<[^>]+>/g, "").trim();
      return !text ? href : text === href ? href : `${text} (${href})`;
    })
    // An image placed on its own line (a block of its own) stays on its own line.
    .replace(/(^|<\/(?:p|h[1-6]|ul|ol|blockquote)>)(\[[^\]\n]*\](?: \([^)\s]+\))?)/gi, "$1$2\n\n")
    .replace(/<li\b[^>]*>/gi, "• ")
    .replace(/<\/li>/gi, "\n")
    .replace(/<\/(p|h[1-6]|blockquote|div|ul|ol)>/gi, "\n\n")
    .replace(/<hr\b[^>]*>/gi, "\n----\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_m, e) => ENTITIES[e])
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ------------------------------ Uploaded images ----------------------------- */

export const IMAGE_DIR = path.join(config.uploadsDir, "images");
export const IMAGE_URL_PREFIX = "/api/templates/images/";
export const IMAGE_FILE_RE = /^[a-f0-9]{40}\.(png|jpe?g|gif|webp)$/;
const IMAGE_SRC_RE = /(<img\b[^>]*?\ssrc=")(?:https?:\/\/[^"/]+)?\/api\/templates\/images\/([a-f0-9]{40}\.(?:png|jpe?g|gif|webp))(")/gi;

/**
 * Images uploaded in the editor live on this server, which people outside the office can't reach,
 * so they travel inside the email as inline attachments (cid:) instead.
 */
export function embedUploadedImages(html) {
  const attachments = new Map();
  const out = String(html ?? "").replace(IMAGE_SRC_RE, (match, start, file, end) => {
    const filePath = path.join(IMAGE_DIR, file);
    if (!fs.existsSync(filePath)) return match;
    const cid = `${file.split(".")[0]}@leadfinder`;
    attachments.set(file, { filename: file, path: filePath, cid, contentDisposition: "inline" });
    return `${start}cid:${cid}${end}`;
  });
  return { html: out, attachments: [...attachments.values()] };
}

/** True when a body has nothing to send: no words and no image (the editor leaves "<p></p>"). */
export function isBlankBody(body) {
  const source = String(body ?? "");
  if (!isHtmlBody(source)) return !source.trim();
  return !/<img\b/i.test(source) && !htmlToText(source).trim();
}
