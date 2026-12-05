"""Finds a company's decision maker (CEO, founder, owner, MD, principal…) and its LinkedIn company page.

LinkedIn itself is never opened: profiles and company pages are found through Google search, and the
name, role, industry, company size and follower count are read from the search results.

Two ways to search:
  * SERPER_API_KEY set (serper.dev): Google results over an API. No browser, no robot checks.
  * Otherwise a visible Chrome window searches Google. When Google asks "are you a robot?", the run
    pauses until the person using the app solves the check in that window. Nothing here solves it.
    The window keeps its own browser profile, so Google remembers the check was passed.
"""

import asyncio
import os
import random
import re
from pathlib import Path
from urllib.parse import quote_plus, urlparse

import httpx

from protocol import Control, emit, log

PROFILE_DIR = Path(__file__).with_name(".search-profile")
CAPTCHA_WAIT_SECONDS = 300
# Pause between Google searches in the browser, like a person reading the results.
BROWSER_PAUSE_SECONDS = (4.0, 8.0)

# Lower rank = more senior. The first pattern that matches a result decides its role.
ROLES = [
    (0, "CEO", r"\bceo\b|chief executive"),
    (1, "Founder", r"\bco-?founder\b|\bfounder\b"),
    (1, "Owner", r"\bowner\b|\bproprietor\b"),
    (2, "Managing Director", r"\bmanaging director\b|\bmd\b"),
    (3, "President", r"(?<!vice )\bpresident\b"),
    (3, "Chairman", r"\bchair(?:man|woman|person)\b"),
    (3, "Principal", r"\bprincipal\b|\bhead ?(?:master|mistress)\b|\bhead of school\b"),
    (4, "Director", r"\b(?:executive |country |general )?director\b"),
    (5, "General Manager", r"\bgeneral manager\b|\bgm\b"),
]
ROLE_QUERY = '(CEO OR founder OR owner OR "managing director" OR principal OR director)'
# "Former CEO", "Assistant to the CEO", "Vice President"…: not the current decision maker.
NOT_THE_ROLE_RE = re.compile(r"\b(?:former|ex|ex-|assistant|deputy|associate|vice|to the|of the|office of)\s*[-–]?\s*$", re.I)
NAME_NOISE = {
    "the", "and", "of", "pvt", "private", "ltd", "limited", "inc", "llc", "llp", "co", "company", "corp",
    "corporation", "group", "plc", "smc", "&", "-", "pk", "uae", "intl",
}
FOLLOWERS_RE = re.compile(r"([\d.,]+\s*[KkMm]?)\s+followers", re.I)
SIZE_RE = re.compile(r"(?:company size|employees?)[:\s]*([\d,]+\s*(?:-|–|to)\s*[\d,]+|[\d,]+\+?)\s*(?:employees)?", re.I)
SIZE_ALT_RE = re.compile(r"\b([\d,]+\s*(?:-|–)\s*[\d,]+|[\d,]+\+)\s+employees\b", re.I)
INDUSTRY_RE = re.compile(r"Industry[:\s]+([A-Za-z][^·|\n.;]{2,60})", re.I)
EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
PERSONAL_DOMAINS = ("gmail.", "yahoo.", "hotmail.", "outlook.", "live.", "icloud.", "aol.", "proton")

RESULTS_JS = r"""() => [...document.querySelectorAll('#search a:has(h3)')].map((a) => {
  const box = a.closest('div.MjjYud, div.g, div[data-hveid]') || a.parentElement;
  const snippet = box?.querySelector('.VwiC3b, [data-sncf], [style*="-webkit-line-clamp"]')?.innerText
    || (box?.innerText || '').replace(a.innerText, '');
  return {
    link: a.href,
    title: a.querySelector('h3').innerText.trim(),
    snippet: snippet.replace(/\s+/g, ' ').trim(),
    box: (box?.innerText || '').trim(),
  };
})"""
# In a result box: "LinkedIn · Murad Ali", then e.g. "Islamabad, Pakistan · Co founder · Sencillo smart".
SOURCE_LINE_RE = re.compile(r"^LinkedIn\s*·\s*(.+)$", re.M)
FOLLOWERS_LINE_RE = re.compile(r"^[\d.,]+[KkMm]?\+?\s+(followers|connections)$", re.I)


WINDOW_CLOSED = "The Google search window was closed, so the LinkedIn lookup stopped. Run it again and leave the window open."


class SearchBlocked(Exception):
    """Search can't continue (robot check not solved, API key rejected or out of credit)."""


def _tokens(name: str) -> list[str]:
    words = re.findall(r"[a-z0-9]+", name.lower())
    return [w for w in words if w not in NAME_NOISE and len(w) > 1]


def _mentions_company(text: str, company: str, domain: str | None) -> bool:
    """True when a search result is about this company (most of its name, or its domain, appears)."""
    haystack = " ".join(re.findall(r"[a-z0-9]+", text.lower()))
    words = _tokens(company)
    if domain:
        label = domain.split(".")[0]
        if len(label) >= 4 and re.search(rf"\b{re.escape(label)}\b", haystack):
            return True
    if not words:
        return False
    hits = sum(1 for w in words if re.search(rf"\b{re.escape(w)}\b", haystack))
    return hits >= max(1, round(len(words) * 0.6))


def _role_of(text: str) -> tuple[int, str] | None:
    for rank, label, pattern in ROLES:
        for m in re.finditer(pattern, text, re.I):
            if not NOT_THE_ROLE_RE.search(text[max(0, m.start() - 20) : m.start()]):
                return rank, label
    return None


def _clean_name(part: str) -> str | None:
    name = re.sub(r"\s*\(.*?\)|,.*$", "", part).strip(" -–|·")
    words = name.split()
    if not 2 <= len(words) <= 5 or any(ch.isdigit() for ch in name) or len(name) > 60:
        return None
    return name


def _profile_url(link: str) -> str | None:
    """https://linkedin.com/in/<id> for a LinkedIn profile link (any country subdomain), else None."""
    parsed = urlparse(link)
    if not parsed.netloc.lower().endswith("linkedin.com"):
        return None
    m = re.match(r"/in/([^/?#]+)", parsed.path)
    return f"https://linkedin.com/in/{m.group(1)}" if m else None


def _company_url(link: str) -> str | None:
    parsed = urlparse(link)
    if not parsed.netloc.lower().endswith("linkedin.com"):
        return None
    m = re.match(r"/company/([^/?#]+)", parsed.path)
    return f"https://linkedin.com/company/{m.group(1)}" if m else None


LOCATION_RE = re.compile(r"Location:\s*([^·|.]+?)\s*(?:·|\||\.|$)", re.I)
EXPERIENCE_RE = re.compile(r"Experience:\s*([^·|]+?)\s*(?:·|\||$)", re.I)
AT_COMPANY_RE = re.compile(r"\bat\s+([A-Z0-9][^·|,.]{1,60})")
ROLE_WORD_RE = re.compile(
    r"\b(manager|head|officer|chief|lead|director|engineer|consultant|founder|owner|partner|president|"
    r"ceo|cfo|cto|coo|cmo|cio|vp|executive|specialist|analyst|principal|chairman|md|gm)\b",
    re.I,
)


def _looks_like_role(text: str, titles: list[str]) -> bool:
    low = text.lower()
    return bool(ROLE_WORD_RE.search(text)) or any(t.lower() in low for t in titles)


def _meta_line(box: str) -> str | None:
    """The "Location · Title · Company" line under "LinkedIn · Name" (skipping the follower count)."""
    lines = [l.strip() for l in box.split("\n") if l.strip()]
    for i, line in enumerate(lines):
        if SOURCE_LINE_RE.match(line):
            for nxt in lines[i + 1 : i + 3]:
                if FOLLOWERS_LINE_RE.match(nxt):
                    continue
                return nxt if "·" in nxt and len(nxt) < 200 else None
    return None


def people_search_url(name: str, company: str | None) -> str:
    """LinkedIn people search for someone whose profile link Google didn't reveal."""
    return "https://www.linkedin.com/search/results/people/?keywords=" + quote_plus(" ".join(p for p in (name, company) if p))


def parse_profile(result: dict, titles: list[str] | None = None) -> dict | None:
    """{name, headline, company, location, linkedin} from one Google result for a LinkedIn profile.

    Titles look like "Jane Roe - IT Director - Acme Corp | LinkedIn" or "Asif Peer - Systems Limited | LinkedIn";
    snippets like "IT Director at Acme Corp · Experience: Acme Corp · Location: New York". In the browser,
    Google shows "LinkedIn · Name" and "Location · Title · Company" lines instead, and may hide the link.
    """
    link = result.get("link", "")
    url = _profile_url(link)
    box = result.get("box", "")
    source = SOURCE_LINE_RE.search(box)
    if not url and (not source or "linkedin.com" in link):
        return None  # not LinkedIn, or a LinkedIn page that isn't a person (jobs, directory…)
    title = re.sub(r"\s*\|\s*LinkedIn.*$", "", result.get("title", ""), flags=re.I)
    title = re.sub(r"\s*(\.\.\.|…)$", "", title)
    parts = [p.strip() for p in re.split(r"\s+[-–—|]\s+", title) if p.strip()]
    name = _clean_name(parts[0]) if parts else None
    if not name:
        return None
    # A hidden link is trusted only when "LinkedIn · <name>" matches the name in the title.
    if not url and source.group(1).strip().lower() != name.lower():
        return None
    meta = _meta_line(box)
    snippet = result.get("snippet", "")
    headline = company = None
    if len(parts) >= 3:
        headline, company = parts[1], parts[2]
    elif len(parts) == 2:
        if _looks_like_role(parts[1], titles or []):
            headline = parts[1]
        else:
            company = parts[1]
    if headline and (m := AT_COMPANY_RE.search(headline)):
        headline, company = headline[: m.start()].strip(), company or m.group(1)
    if not company and (m := EXPERIENCE_RE.search(snippet)):
        company = m.group(1)
    meta_location = None
    if meta:
        # "Location · Title · Company", "Title · Company" or "Location · Title": more reliable than the title.
        bits = [b.strip() for b in meta.split("·") if b.strip()]
        if len(bits) >= 3:
            meta_location, headline, company = bits[0], bits[1], bits[2]
        elif len(bits) == 2 and _looks_like_role(bits[0], titles or []):
            headline, company = bits[0], bits[1]
        elif len(bits) == 2:
            meta_location, headline = bits[0], bits[1]
    elif source:
        # Browser results without that line: the title holds a self-description, not a company.
        company = None
    # "Owner, Modern Group of companies" -> role "Owner" at "Modern Group of companies" ("Founder, CEO" stays).
    if headline and not company and (m := re.match(r"^(.{2,40}?),\s+(.{3,60})$", headline)):
        if _looks_like_role(m.group(1), titles or []) and not _looks_like_role(m.group(2), titles or []):
            headline, company = m.group(1), m.group(2)
    if not headline:
        role = _role_of(snippet)
        if m := AT_COMPANY_RE.search(snippet):
            before = snippet[: m.start()].split("·")[-1].strip()
            headline = before if before and len(before) <= 80 else (role[1] if role else None)
            company = company or m.group(1)
        elif role:
            headline = role[1]
    location = m.group(1).strip() if (m := LOCATION_RE.search(snippet)) else meta_location
    company = (company or "").strip(" .…") or None
    return {
        "name": name,
        "headline": (headline or "")[:80].strip() or None,
        "company": company,
        "location": location,
        "linkedin": url or people_search_url(name, company),
        "linkedinExact": bool(url),
        "snippet": f"{snippet} · {meta}" if meta else snippet,
    }


def pick_decision_maker(results: list[dict], company: str, domain: str | None) -> dict | None:
    """The most senior person in the results who works at `company`."""
    best = None
    for r in results:
        person = parse_profile(r)
        if not person:
            continue
        text = " · ".join(filter(None, (r.get("title", ""), person["company"], person["snippet"])))
        if not _mentions_company(text, company, domain):
            continue
        # "Founder & CEO" is kept as written; a headline without a role gets the role found in the snippet.
        role = _role_of(person["headline"] or "") or _role_of(text)
        if not role:
            continue
        headline = person["headline"] if person["headline"] and _role_of(person["headline"]) else role[1]
        candidate = {"rank": role[0], "name": person["name"], "title": headline[:80], "linkedin": person["linkedin"], "snippet": person["snippet"]}
        if best is None or candidate["rank"] < best["rank"]:
            best = candidate
    return best


def read_company(results: list[dict], company: str, domain: str | None) -> dict | None:
    """LinkedIn company page, industry, size and followers from the results of a company search."""
    for r in results:
        url = _company_url(r.get("link", ""))
        if not url:
            continue
        text = f"{r.get('title', '')} · {r.get('snippet', '')}"
        slug = url.rsplit("/", 1)[1].replace("-", " ")
        if not (_mentions_company(text, company, domain) or _mentions_company(slug, company, domain)):
            continue
        info = {"linkedin": url, "industry": None, "size": None, "followers": None}
        if m := INDUSTRY_RE.search(text):
            info["industry"] = m.group(1).strip()
        if m := (SIZE_RE.search(text) or SIZE_ALT_RE.search(text)):
            size = re.sub(r"\s*(?:-|–|to)\s*", "-", m.group(1).strip())
            if re.search(r"\d", size):
                info["size"] = f"{size} employees"
        if m := FOLLOWERS_RE.search(text):
            info["followers"] = m.group(1).replace(" ", "")
        return info
    return None


def email_guesses(name: str, domain: str | None) -> list[str]:
    """Common work-email patterns for a person. Guesses only: never verified."""
    if not domain or domain.startswith(PERSONAL_DOMAINS):
        return []
    words = [w for w in re.findall(r"[a-z]+", name.lower()) if w not in {"dr", "mr", "mrs", "ms", "engr", "prof", "sir"}]
    if not words:
        return []
    first, last = words[0], words[-1] if len(words) > 1 else ""
    guesses = [f"{first}@{domain}"]
    if last:
        guesses += [f"{first}.{last}@{domain}", f"{first[0]}{last}@{domain}"]
    return guesses


def website_domain(website: str | None) -> str | None:
    """The company's own domain; None for a missing website or a social page (facebook.com is not theirs)."""
    from contacts import social_network

    if not website or social_network(website):
        return None
    host = urlparse(website if "://" in website else "https://" + website).netloc.lower().removeprefix("www.")
    return host.split(":")[0] or None


class SerperSearch:
    """Google results through serper.dev."""

    # Normal Google results over the API, where site:linkedin.com/in/ works.
    honors_site = True

    def __init__(self, key: str) -> None:
        self._http = httpx.AsyncClient(timeout=20, headers={"X-API-KEY": key, "Content-Type": "application/json"})

    async def search(self, query: str, start: int = 0) -> list[dict]:
        response = await self._http.post(
            "https://google.serper.dev/search", json={"q": query, "num": 10, "page": start // 10 + 1}
        )
        if response.status_code in (401, 403):
            raise SearchBlocked("Serper rejected the API key (check SERPER_API_KEY in backend/.env).")
        if response.status_code == 429 or (response.status_code == 400 and "credit" in response.text.lower()):
            raise SearchBlocked("The Serper account is out of searches.")
        response.raise_for_status()
        results = []
        for item in response.json().get("organic", []):
            extra = " · ".join(f"{k}: {v}" for k, v in (item.get("attributes") or {}).items())
            results.append({"link": item.get("link", ""), "title": item.get("title", ""), "snippet": f"{item.get('snippet', '')} · {extra}"})
        return results

    async def close(self) -> None:
        await self._http.aclose()


class BrowserSearch:
    """Google in a visible Chrome window; waits for the person to solve any robot check."""

    # Google ignores site: for this browser (it returns job boards and videos instead), so queries use the
    # word "linkedin" and LinkedIn results are recognised by their "LinkedIn · Name" line.
    honors_site = False

    def __init__(self, control: Control) -> None:
        self._control = control
        self._playwright = None
        self._context = None
        self._page = None
        self._last = 0.0

    async def _ensure(self):
        if self._page:
            return self._page
        from playwright.async_api import async_playwright

        self._playwright = await async_playwright().start()
        self._context = await self._playwright.chromium.launch_persistent_context(
            str(PROFILE_DIR), headless=False, locale="en-US", viewport={"width": 1200, "height": 850}
        )
        self._page = self._context.pages[0] if self._context.pages else await self._context.new_page()
        return self._page

    @staticmethod
    def _is_robot_check(page) -> bool:
        return "/sorry/" in page.url or "google.com/recaptcha" in page.url

    async def _wait_for_person(self, page) -> None:
        emit(
            "status",
            text="Google wants to confirm you're not a robot. Solve the check in the Chrome window that "
            "opened on the server computer; the search carries on by itself.",
        )
        try:
            await page.bring_to_front()
        except Exception:
            pass
        loop = asyncio.get_running_loop()
        deadline = loop.time() + CAPTCHA_WAIT_SECONDS
        while self._is_robot_check(page):
            if page.is_closed():
                raise SearchBlocked(WINDOW_CLOSED)
            if self._control.cancelled:
                raise SearchBlocked("Cancelled.")
            if loop.time() > deadline:
                raise SearchBlocked("Google's robot check wasn't solved within 5 minutes. Run the search again to retry.")
            await asyncio.sleep(2)
        await page.wait_for_load_state("domcontentloaded")
        emit("status", text="Thanks. Searching LinkedIn profiles again…")

    async def _accept_consent(self, page) -> None:
        if "consent." not in page.url:
            return
        for selector in ('button:has-text("Accept all")', 'button:has-text("I agree")', 'form[action*="consent"] button'):
            try:
                await page.click(selector, timeout=2000)
                await page.wait_for_load_state("domcontentloaded")
                return
            except Exception:
                continue

    async def search(self, query: str, start: int = 0) -> list[dict]:
        try:
            return await self._search(query, start)
        except SearchBlocked:
            raise
        except Exception as exc:
            if self._page and self._page.is_closed() or "has been closed" in str(exc):
                raise SearchBlocked(WINDOW_CLOSED) from exc
            raise

    async def _search(self, query: str, start: int) -> list[dict]:
        page = await self._ensure()
        loop = asyncio.get_running_loop()
        wait = self._last + random.uniform(*BROWSER_PAUSE_SECONDS) - loop.time()
        if wait > 0:
            await asyncio.sleep(wait)
        await page.goto(f"https://www.google.com/search?hl=en&num=10&q={quote_plus(query)}" + (f"&start={start}" if start else ""), wait_until="domcontentloaded", timeout=45000)
        await self._accept_consent(page)
        if self._is_robot_check(page):
            await self._wait_for_person(page)
        try:
            await page.wait_for_selector("#search, #botstuff", timeout=10000)
        except Exception:
            pass
        self._last = loop.time()
        results = await page.evaluate(RESULTS_JS)
        await self._reveal_links(results)
        return results

    async def _reveal_links(self, results: list[dict]) -> None:
        """Google hides result links behind /goto?url=… redirects. Reads the redirect only (LinkedIn is not
        opened). Once Google answers with a wait page instead, the remaining links stay hidden."""
        for r in results:
            link = r.get("link", "")
            if "linkedin.com" in link or not SOURCE_LINE_RE.search(r.get("box", "")):
                continue
            if not re.search(r"google\.[^/]+/(goto|url)\?", link):
                continue
            try:
                response = await self._context.request.get(link, max_redirects=0, timeout=6000)
            except Exception:
                return
            location = response.headers.get("location", "")
            if response.status in (301, 302, 303, 307) and location.startswith("http"):
                r["link"] = location
            else:
                return

    async def close(self) -> None:
        try:
            if self._context:
                await asyncio.wait_for(self._context.close(), timeout=10)
            if self._playwright:
                await self._playwright.stop()
        except Exception:
            pass


def make_searcher(control: Control):
    """Serper when SERPER_API_KEY is set, else Google in a visible Chrome window."""
    key = os.environ.get("SERPER_API_KEY", "").strip()
    return SerperSearch(key) if key else BrowserSearch(control)


async def find_people(leads: list[dict], control: Control, done: list[int], total: int) -> None:
    """Emits a "result" with decisionMaker / company for each lead in `leads` ({id, businessName, city, companyWebsite})."""
    searcher = make_searcher(control)
    found_people = 0
    try:
        for lead in leads:
            if not await control.checkpoint():
                return
            company = lead["businessName"].strip()
            domain = website_domain(lead.get("companyWebsite"))
            emit("status", text=f"Looking up the decision maker at {company} on LinkedIn ({found_people} found so far)…")
            # The browser's Google ignores site:, so it gets the word "linkedin" instead.
            people_scope = "site:linkedin.com/in" if searcher.honors_site else "linkedin"
            company_scope = "site:linkedin.com/company" if searcher.honors_site else "linkedin company"
            try:
                people = await searcher.search(f'{people_scope} "{company}" {ROLE_QUERY}')
                person = pick_decision_maker(people, company, domain)
                if not person and lead.get("city"):
                    people = await searcher.search(f'{people_scope} {company} {lead["city"]} {ROLE_QUERY}')
                    person = pick_decision_maker(people, company, domain)
                page = await searcher.search(f'{company_scope} "{company}"')
                info = read_company(page, company, domain)
            except SearchBlocked as exc:
                emit("error", message=str(exc))
                return
            except Exception as exc:
                log(f"LinkedIn lookup failed for {company}: {exc!r}")
                person = info = None

            maker = None
            if person:
                found_people += 1
                snippet_emails = [e for e in EMAIL_RE.findall(person["snippet"]) if domain and e.lower().endswith("@" + domain)]
                maker = {
                    "name": person["name"],
                    "title": person["title"],
                    "linkedin": person["linkedin"],
                    "email": snippet_emails[0].lower() if snippet_emails else None,
                    "emailGuesses": email_guesses(person["name"], domain),
                }
            emit("result", id=lead["id"], decisionMaker=maker, company=info, peopleChecked=True)
            done[0] += 1
            emit("progress", done=done[0], total=total)
    finally:
        await searcher.close()
