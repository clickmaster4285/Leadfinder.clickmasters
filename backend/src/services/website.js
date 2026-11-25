/**
 * One consistent form for every lead website: https, no "www.", no tracking parameters or
 * #fragments, and no trailing slash on a bare domain.
 *   "http://www.szia.ae/"            -> "https://szia.ae"
 *   "www.agakhanschools.org/Pakistan" -> "https://agakhanschools.org/Pakistan"
 * Values that are not http(s) web addresses are returned trimmed but otherwise unchanged.
 */
export function normalizeWebsite(value) {
  if (value == null) return null;
  let text = String(value).trim();
  if (!text) return null;
  if (/^(mailto|tel|javascript|data):/i.test(text)) return text;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text.replace(/^\/+/, "")}`;
  let url;
  try {
    url = new URL(text);
  } catch {
    return text;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return text;

  url.protocol = "https:";
  url.hostname = url.hostname.replace(/^www\./i, "");
  if (url.port === "80" || url.port === "443") url.port = "";
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_|fbclid$|gclid$|mibextid$)/i.test(key)) url.searchParams.delete(key);
  }
  const out = url.toString();
  return url.pathname === "/" && !url.search ? out.replace(/\/$/, "") : out;
}

/** Mongo filter for stored websites that are not in normalized form yet. */
export const UNNORMALIZED_WEBSITE = /^(?!https:\/\/|mailto:|tel:)|^https?:\/\/www\.|^https:\/\/[^/?#]+\/$|#|[?&](utm_|fbclid=|gclid=|mibextid=)/i;

const SOCIAL_HOSTS = [
  "facebook.com", "fb.com", "fb.me", "instagram.com", "linkedin.com", "twitter.com", "x.com",
  "tiktok.com", "youtube.com", "youtu.be", "wa.me", "whatsapp.com", "linktr.ee",
];

/** True for social/profile pages (Facebook, Instagram, …) that Google sometimes lists as a website. */
export function isSocialWebsite(value) {
  if (!value) return false;
  try {
    const host = new URL(/:\/\//.test(value) ? value : `https://${value}`).hostname.toLowerCase();
    return SOCIAL_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}
