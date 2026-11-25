"""Inspects a business website: finds a public contact email and phone number (home page plus likely
contact pages) and audits the site — reachability, HTTPS, mobile support, speed, platform, age and
social links."""

import asyncio
import html
import re
import sys
import time
from dataclasses import dataclass
from datetime import date
from urllib.parse import unquote, urljoin, urlparse

import httpx

EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}")
HREF_RE = re.compile(r'href=["\']([^"\']+)["\']', re.IGNORECASE)
TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.IGNORECASE | re.DOTALL)
VIEWPORT_RE = re.compile(r'<meta[^>]+name=["\']viewport["\']', re.IGNORECASE)
GENERATOR_RE = re.compile(r'<meta[^>]+name=["\']generator["\'][^>]+content=["\']([^"\']+)', re.IGNORECASE)
COPYRIGHT_RE = re.compile(r"(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?((?:19|20)\d{2})", re.IGNORECASE)
CONTACT_HINTS = ("contact", "about", "impressum", "kontakt", "reach", "get-in-touch")
# Pages where contact details usually are, best first ("about" pages only as a last resort).
CONTACT_PAGE_HINTS = ("contact", "kontakt", "reach", "get-in-touch", "impressum")
# Tried when the site doesn't link a contact page that we recognise.
FALLBACK_CONTACT_PATHS = ("/contact-us", "/contact", "/contactus", "/contact.html")
FALLBACK_ABOUT_PATHS = ("/about-us", "/about")
IGNORED_SUFFIXES = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".css", ".js")
NON_PAGE_SUFFIXES = IGNORED_SUFFIXES + (".pdf", ".ico", ".woff", ".woff2", ".ttf", ".xml", ".json", ".zip", ".mp4")
# Cloudflare hides emails as <a data-cfemail="hex"> or /cdn-cgi/l/email-protection#hex.
CF_EMAIL_RE = re.compile(r"""(?:data-cfemail=["']|email-protection#)([0-9a-fA-F]{8,})""", re.IGNORECASE)
# "info [at] site [dot] com" / "info(at)site(dot)com" style obfuscation.
OBFUSCATED_EMAIL_RE = re.compile(
    r"([A-Za-z0-9._%+-]+)\s*[\[\(\{]\s*at\s*[\]\)\}]\s*([A-Za-z0-9-]+(?:\s*[\[\(\{]\s*dot\s*[\]\)\}]\s*[A-Za-z0-9-]+)+)",
    re.IGNORECASE,
)
OBFUSCATED_DOT_RE = re.compile(r"\s*[\[\(\{]\s*dot\s*[\]\)\}]\s*", re.IGNORECASE)
IGNORED_DOMAINS = (
    "example.com", "domain.com", "email.com", "yourdomain.com", "sentry.io",
    "wixpress.com", "sentry-next.wixpress.com", "godaddy.com", "w3.org", "schema.org",
    # Platform addresses that appear in page code, never the business's own.
    "google.com", "facebook.com", "fb.com", "instagram.com", "support.facebook.com",
)
MAX_PAGES = 6
# Small-business sites are often slow: a normal first try, then one longer retry.
RETRY_TIMEOUT = httpx.Timeout(25.0, connect=15.0)

# Phone sources, most reliable first: click-to-call links, schema.org data, WhatsApp links, then
# numbers written next to a "Phone:" / "Call us" style label in the page text.
TEL_HREF_RE = re.compile(r'href=["\']\s*tel:([^"\']+)["\']', re.IGNORECASE)
SCHEMA_PHONE_RES = (
    re.compile(r'"telephone"\s*:\s*"([^"]{6,40})"', re.IGNORECASE),
    re.compile(r'itemprop=["\']telephone["\'][^>]*content=["\']([^"\']{6,40})["\']', re.IGNORECASE),
    re.compile(r'itemprop=["\']telephone["\'][^>]*>\s*([^<]{6,40})<', re.IGNORECASE),
)
WHATSAPP_PHONE_RE = re.compile(r"(?:wa\.me/|api\.whatsapp\.com/send/?\?phone=)\+?(\d{8,15})", re.IGNORECASE)
LABELLED_PHONE_RE = re.compile(
    r"\b(?:phone|tel|telephone|call|mobile|cell|whatsapp|contact|ph)\b\.?(?:\s*(?:no|number)\b\.?)?(?:\s*#)?"
    r"(?:(?!\.\s)[^\d+<>#?!]){0,25}?"  # a few words ("us today:"), but not across a sentence end
    r"(\+?\(?\d[\d\s().\-]{5,20}\d)",
    re.IGNORECASE,
)
TAG_RE = re.compile(r"<(script|style)[^>]*>.*?</\1>|<[^>]+>", re.IGNORECASE | re.DOTALL)

# Fingerprints in the home page HTML -> site platform.
PLATFORMS = (
    ("WordPress", ("wp-content/", "wp-includes/")),
    ("Wix", ("static.wixstatic.com", "wix.com/", "_wixCIDX")),
    ("Shopify", ("cdn.shopify.com", "Shopify.theme")),
    ("Squarespace", ("squarespace.com", "static1.squarespace")),
    ("Webflow", ("webflow.com", "w-webflow")),
    ("Weebly", ("weebly.com", "editmysite.com")),
    ("GoDaddy Builder", ("img1.wsimg.com", "godaddy.com/websites")),
    ("Blogger", ("blogger.com", "blogspot.com")),
    ("Google Sites", ("sites.google.com",)),
    ("Joomla", ("/media/jui/", "Joomla!")),
    ("Drupal", ("Drupal.settings", "/sites/default/files")),
)
SOCIAL_PATTERNS = {
    "facebook": re.compile(r"https?://(?:www\.|m\.)?(?:facebook|fb)\.com/(?!sharer|share|dialog|plugins|tr\b)[^\s\"'<>?]+", re.I),
    "instagram": re.compile(r"https?://(?:www\.)?instagram\.com/(?!p/|share)[A-Za-z0-9_.]+", re.I),
    "linkedin": re.compile(r"https?://(?:[a-z]{2,3}\.)?linkedin\.com/(?:company|in|school)/[^\s\"'<>?]+", re.I),
    "twitter": re.compile(r"https?://(?:www\.)?(?:twitter|x)\.com/(?!intent|share|home)[A-Za-z0-9_]{2,}", re.I),
    "youtube": re.compile(r"https?://(?:www\.)?youtube\.com/(?:@|channel/|c/|user/)[^\s\"'<>?]+", re.I),
    "tiktok": re.compile(r"https?://(?:www\.)?tiktok\.com/@[A-Za-z0-9_.]+", re.I),
    "whatsapp": re.compile(r"https?://(?:wa\.me|api\.whatsapp\.com/send)[^\s\"'<>]*", re.I),
}

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "en-US,en;q=0.9",
}


def _domain(url: str) -> str:
    host = urlparse(url).netloc.lower()
    return host[4:] if host.startswith("www.") else host


def _decode_cfemail(hex_string: str) -> str | None:
    try:
        data = bytes.fromhex(hex_string)
        return "".join(chr(b ^ data[0]) for b in data[1:])
    except ValueError:
        return None


def _emails_in(page_html: str) -> list[str]:
    text = html.unescape(page_html).replace("%40", "@")
    candidates = EMAIL_RE.findall(text)
    for hex_string in CF_EMAIL_RE.findall(text):
        decoded = _decode_cfemail(hex_string)
        if decoded and EMAIL_RE.fullmatch(decoded):
            candidates.append(decoded)
    for user, domain in OBFUSCATED_EMAIL_RE.findall(text):
        candidates.append(f"{user}@{OBFUSCATED_DOT_RE.sub('.', domain)}")
    found = []
    for match in candidates:
        email = match.strip(".").lower()
        domain = email.split("@", 1)[1]
        if email.endswith(IGNORED_SUFFIXES) or domain in IGNORED_DOMAINS:
            continue
        if email not in found:
            found.append(email)
    return found


def _clean_phone(raw: str) -> str | None:
    """Tidies a phone number and rejects anything that is not 7–15 digits (dates, prices, ids)."""
    phone = unquote(raw).split("?")[0].split(";")[0]
    phone = re.sub(r"\s+", " ", phone).strip(" .-/")
    digits = re.sub(r"\D", "", phone)
    if not 7 <= len(digits) <= 15 or len(set(digits)) < 3:
        return None
    # Keep only phone characters, e.g. "+92 (42) 111-222-333".
    return re.sub(r"[^\d+()\s.-]", "", phone).strip() or None


def _phones_in(page_html: str) -> list[str]:
    text = html.unescape(page_html)
    candidates = TEL_HREF_RE.findall(text)
    for pattern in SCHEMA_PHONE_RES:
        candidates += pattern.findall(text)
    candidates += ["+" + n for n in WHATSAPP_PHONE_RE.findall(text)]
    visible = re.sub(r"\s+", " ", TAG_RE.sub(" ", text))
    candidates += LABELLED_PHONE_RE.findall(visible)

    found, seen_digits = [], set()
    for raw in candidates:
        phone = _clean_phone(raw)
        if not phone:
            continue
        digits = re.sub(r"\D", "", phone)
        # The same number often appears with and without the country code.
        if any(digits.endswith(d[-9:]) or d.endswith(digits[-9:]) for d in seen_digits):
            continue
        seen_digits.add(digits)
        found.append(phone)
    return found


def _contact_links(base_url: str, page_html: str) -> list[str]:
    site = _domain(base_url)
    links = []
    for href in HREF_RE.findall(page_html):
        if href.startswith(("mailto:", "tel:", "javascript:")):
            continue
        absolute = urljoin(base_url, href).split("#")[0]
        path = urlparse(absolute).path.lower()
        # Skip assets such as wp-content/plugins/contact-form-7/.../styles.css.
        if path.endswith(NON_PAGE_SUFFIXES) or "/wp-content/" in path or "/wp-includes/" in path:
            continue
        if _domain(absolute) == site and any(h in path for h in CONTACT_HINTS):
            links.append(absolute)
    return links


def _page_key(url: str) -> str:
    """Same page regardless of scheme, www, trailing slash or query: /contact-us == /contact-us/."""
    parsed = urlparse(url)
    return _domain(url) + (parsed.path.rstrip("/").lower() or "/")


def _pages_to_visit(base_url: str, page_html: str) -> list[str]:
    """Contact pages the site links to, then common contact addresses (only when none is linked),
    then "about" pages."""
    linked = _contact_links(base_url, page_html)
    is_contact = lambda u: any(h in urlparse(u).path.lower() for h in CONTACT_PAGE_HINTS)
    contact = [u for u in linked if is_contact(u)]
    about = [u for u in linked if not is_contact(u)]
    guessed = [] if contact else [urljoin(base_url, p) for p in FALLBACK_CONTACT_PATHS]
    ordered = contact + guessed + about + [urljoin(base_url, p) for p in FALLBACK_ABOUT_PATHS]
    seen, pages = set(), []
    for url in ordered:
        key = _page_key(url)
        if key not in seen:
            seen.add(key)
            pages.append(url)
    return pages


ROLE_EMAIL_RE = re.compile(
    r"^(info|contact|contactus|hello|hi|enquir(y|ies)|inquir(y|ies)|admissions?|admin|office|mail|sales|"
    r"support|help|reception|appointments?|bookings?|frontdesk|query|queries|principal)\b",
    re.IGNORECASE,
)


def _best(emails: list[str], site: str) -> str | None:
    """Prefer an address on the business's own domain, then anything else found; within each,
    prefer a general business address (info@, contact@, admissions@ …) over a person's."""
    own = [e for e in emails if e.split("@", 1)[1].endswith(site)]
    for group in (own, emails):
        role = [e for e in group if ROLE_EMAIL_RE.match(e.split("@", 1)[0])]
        if role or group:
            return (role or group)[0]
    return None


def _socials(page_html: str, found: dict) -> None:
    text = html.unescape(page_html)
    for network, pattern in SOCIAL_PATTERNS.items():
        if network not in found:
            match = pattern.search(text)
            if match:
                found[network] = match.group(0).rstrip("/\\.,;")


def _audit_home(page: str, status: int, final_url: str, elapsed_ms: int) -> dict:
    title = TITLE_RE.search(page)
    generator = GENERATOR_RE.search(page)
    platform = next((name for name, marks in PLATFORMS if any(m in page for m in marks)), None)
    if not platform and generator:
        platform = generator.group(1).split()[0][:40]
    years = [int(y) for y in COPYRIGHT_RE.findall(page) if int(y) <= date.today().year]
    return {
        "reachable": True,
        "statusCode": status,
        "finalUrl": final_url,
        "https": final_url.startswith("https://"),
        "mobileFriendly": bool(VIEWPORT_RE.search(page)),
        "loadMs": elapsed_ms,
        "platform": platform,
        "title": html.unescape(title.group(1)).strip()[:200] if title else None,
        "copyrightYear": max(years) if years else None,
    }


@dataclass
class Page:
    status: int
    url: str
    html: str
    text: str = ""  # rendered visible text (browser pages only)


# Status codes that usually mean "bot protection", which a real browser often gets past.
BLOCKED_STATUSES = {401, 403, 406, 409, 429, 503}
BROWSER_PAGES = 3


async def _get(client: httpx.AsyncClient, url: str) -> httpx.Response:
    """GET with one slower retry when the site times out or drops the connection."""
    try:
        return await client.get(url)
    except (httpx.TimeoutException, httpx.NetworkError, httpx.RemoteProtocolError):
        return await client.get(url, timeout=RETRY_TIMEOUT)


async def _http_page(client: httpx.AsyncClient, url: str) -> Page | None:
    try:
        response = await _get(client, url)
    except httpx.HTTPError:
        return None
    if "html" not in response.headers.get("content-type", "") and response.status_code < 400:
        return None
    return Page(response.status_code, str(response.url), response.text)


def _variants(website: str) -> list[str]:
    """https://domain (no www) first; then https://www.domain and http://domain for the few sites
    that only answer on those."""
    parsed = urlparse(website)
    host = parsed.netloc.lower()
    bare = host[4:] if host.startswith("www.") else host
    urls = [
        parsed._replace(scheme="https", netloc=bare).geturl(),
        parsed._replace(scheme="https", netloc="www." + bare).geturl(),
        parsed._replace(scheme="http", netloc=bare).geturl(),
    ]
    return list(dict.fromkeys(urls))


def _visible_text_length(page_html: str) -> int:
    return len(re.sub(r"\s+", " ", TAG_RE.sub(" ", page_html)).strip())


class BrowserFetcher:
    """Headless Chromium for sites that block plain HTTP clients or build their pages with JavaScript.

    Launched on first use and shared by every lead in a run; close() it when the run ends.
    """

    def __init__(self, concurrency: int = 2) -> None:
        self._lock = asyncio.Lock()
        self._sem = asyncio.Semaphore(concurrency)
        self._playwright = None
        self._browser = None
        self._context = None
        self._failed = False

    async def _ensure(self):
        async with self._lock:
            if self._context or self._failed:
                return self._context
            try:
                from playwright.async_api import async_playwright

                self._playwright = await async_playwright().start()
                self._browser = await self._playwright.chromium.launch(headless=True)
                self._context = await self._browser.new_context(
                    user_agent=HEADERS["User-Agent"], locale="en-US", ignore_https_errors=True
                )
            except Exception as exc:  # no browser installed: carry on with plain HTTP only
                print(f"Browser fallback unavailable: {exc!r}", file=sys.stderr)
                self._failed = True
            return self._context

    async def page(self, url: str) -> Page | None:
        context = await self._ensure()
        if not context:
            return None
        async with self._sem:
            tab = await context.new_page()
            try:
                response = await tab.goto(url, wait_until="domcontentloaded", timeout=30000)
                try:
                    await tab.wait_for_load_state("networkidle", timeout=8000)
                except Exception:
                    pass  # pages with endless background requests: use what has rendered
                try:
                    text = await tab.inner_text("body", timeout=5000)
                except Exception:
                    text = ""
                return Page(response.status if response else 200, tab.url, await tab.content(), text)
            except Exception:
                return None
            finally:
                await tab.close()

    async def close(self) -> None:
        try:
            if self._browser:
                await asyncio.wait_for(self._browser.close(), timeout=10)
            if self._playwright:
                await self._playwright.stop()
        except Exception:
            pass


async def inspect_site(
    client: httpx.AsyncClient,
    website: str,
    want_email: bool = True,
    want_phone: bool = False,
    browser: BrowserFetcher | None = None,
) -> dict:
    """Returns {"email", "phone", "audit", "socials"} for a business website.

    The home page is always read. Likely contact pages are crawled too while a wanted email
    (on the business's own domain) or phone number is still missing. Slow sites get a retry and the
    other http/https/www forms of the address; with `browser`, sites that block the plain client or
    render their contact details with JavaScript are read in headless Chromium instead.
    """
    if not website.startswith(("http://", "https://")):
        website = "https://" + website
    site = _domain(website)
    socials: dict = {}
    audit: dict = {"reachable": False}
    emails: list[str] = []
    phones: list[str] = []

    def result() -> dict:
        return {
            "email": _best(emails, site) if want_email else None,
            "phone": phones[0] if want_phone and phones else None,
            "audit": audit,
            "socials": socials,
        }

    def satisfied() -> bool:
        # Done when there is a general address (info@, contact@ …) on the business's own domain;
        # a person's address is kept but the remaining contact pages are still checked.
        best = _best(emails, site)
        user, _, domain = (best or "").partition("@")
        email_done = not want_email or bool(best and domain.endswith(site) and ROLE_EMAIL_RE.match(user))
        return email_done and (not want_phone or bool(phones))

    def read(page_html: str) -> None:
        _socials(page_html, socials)
        if want_email:
            emails.extend(e for e in _emails_in(page_html) if e not in emails)
        if want_phone and not phones:
            phones.extend(_phones_in(page_html))

    async def crawl(home: Page, fetch, limit: int) -> None:
        """Reads the home page (header and footer included); when the email or phone is still
        missing, visits the contact pages (then "about" pages) until found or `limit` pages."""
        read(home.html)
        if satisfied():
            return
        queue = _pages_to_visit(home.url, home.html)
        visited = {_page_key(website), _page_key(home.url)}
        # `limit` pages that exist; guessed addresses that turn out not to exist don't use up that
        # budget, but the total number of requests is capped too.
        found_pages = requests = 0
        while queue and found_pages < limit and requests < limit * 2 and not satisfied():
            url = queue.pop(0)
            if _page_key(url) in visited:
                continue
            visited.add(_page_key(url))
            requests += 1
            page = await fetch(url)
            if page and page.status < 400:
                found_pages += 1
                read(page.html)
                # A contact page that only exists under a different address (redirect).
                visited.add(_page_key(page.url))

    # 1. Plain HTTP: fast, and enough for most sites.
    started = time.monotonic()
    home: Page | None = None
    error = "Connect error"
    for url in _variants(website):
        try:
            response = await _get(client, url)
        except httpx.HTTPError as exc:
            error = type(exc).__name__.replace("Error", " error").replace("Exception", "").strip()
            continue
        home = Page(response.status_code, str(response.url), response.text)
        if response.status_code < 400 and "html" not in response.headers.get("content-type", ""):
            audit.update({"statusCode": response.status_code, "error": "Not a web page"})
            return result()
        break
    elapsed = int((time.monotonic() - started) * 1000)

    if home and home.status < 400:
        audit = _audit_home(home.html, home.status, home.url, elapsed)
        await crawl(home, lambda u: _http_page(client, u), MAX_PAGES)
        # Nothing found in the raw HTML: many sites add their contact details with JavaScript,
        # so look again at the rendered home and contact pages. (Skipped when an email on another
        # domain was found, e.g. a gmail address, unless the phone is still missing.)
        if browser and not satisfied() and (not emails or (want_phone and not phones)):
            rendered = await browser.page(home.url)
            if rendered and rendered.status < 400:
                await crawl(rendered, browser.page, BROWSER_PAGES)
        return result()

    # 2. Blocked, failing or unreachable over plain HTTP: try a real browser.
    if browser and (home is None or home.status in BLOCKED_STATUSES or home.status >= 500):
        started = time.monotonic()
        for url in _variants(website)[:2]:
            rendered = await browser.page(url)
            if rendered and rendered.status < 400:
                elapsed = int((time.monotonic() - started) * 1000)
                audit = _audit_home(rendered.html, rendered.status, rendered.url, elapsed)
                audit["viaBrowser"] = True
                await crawl(rendered, browser.page, BROWSER_PAGES)
                return result()

    if home is not None:
        audit.update({"statusCode": home.status, "error": f"HTTP {home.status}"})
    else:
        audit["error"] = error
    return result()


async def find_email(client: httpx.AsyncClient, website: str) -> str | None:
    return (await inspect_site(client, website))["email"]


def make_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        headers=HEADERS,
        timeout=httpx.Timeout(12.0, connect=8.0),
        follow_redirects=True,
        verify=False,  # many small-business sites have broken certificate chains
    )
