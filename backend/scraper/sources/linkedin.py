"""LinkedIn people search, through Google: site:linkedin.com/in/ ("IT Director" OR "CFO") "New York" <niche>.

LinkedIn itself is never opened. Each Google result for a profile becomes one lead: the person's company is
the business, the person is its contact. See decision_makers.py for how Google is searched (Serper API key,
or a visible Chrome window where the person using the app solves any robot check).
"""

from typing import AsyncIterator

from decision_makers import SearchBlocked, make_searcher, parse_profile
from protocol import Control, emit

DEFAULT_TITLES = ["CEO", "Founder", "Owner"]
# Google stops returning new results after a few hundred; this also caps time spent on one query.
MAX_PAGES_PER_QUERY = 10
# A query whose pages bring nothing usable this many times in a row is dropped.
EMPTY_PAGES_TO_STOP = 2


def _quoted(text: str) -> str:
    return '"' + text.replace('"', "").strip() + '"'


def build_queries(params: dict, honors_site: bool = True) -> list[str]:
    """The combined query first, then one per job title to dig deeper when the combined one runs dry.

    With the Serper API: site:linkedin.com/in/ ("IT Director" OR "CFO") "New York" IT Companies.
    In the browser Google ignores site:, so the query starts with the word "linkedin" instead.
    """
    titles = [t for t in (params.get("jobTitles") or []) if t.strip()] or DEFAULT_TITLES
    location = params.get("city") or params.get("country") or ""
    extra = " ".join(p for p in (params.get("niche"), params.get("keyword")) if p)
    tail = " ".join(p for p in (_quoted(location) if location else "", extra) if p)
    scope = "site:linkedin.com/in/" if honors_site else "linkedin"

    def query(group: list[str]) -> str:
        inner = " OR ".join(_quoted(t) for t in group)
        return f"{scope} ({inner}) {tail}".strip()

    queries = [query(titles)]
    if len(titles) > 1:
        queries += [query([t]) for t in titles]
    return queries


def _matches(person: dict, titles: list[str], params: dict) -> bool:
    """Has one of the chosen job titles, and isn't clearly somewhere else than the place searched."""
    role_text = " ".join(filter(None, (person["headline"], person["snippet"]))).lower()
    if not any(t.lower() in role_text for t in titles):
        return False
    location = (person["location"] or "").lower().strip()
    city = (params.get("city") or "").lower().strip()
    country = (params.get("country") or "").lower().strip()
    if location:
        if city:
            # A Karachi search keeps "Karachi Division, Sindh, Pakistan" and a bare "Pakistan", not "Islamabad, …".
            return city in location or location == country
        if country and country not in location:
            return False
    return True


async def search(params: dict, max_results: int, control: Control) -> AsyncIterator[dict]:
    """Yields {name, headline, company, location, linkedin} for up to `max_results` people."""
    titles = [t for t in (params.get("jobTitles") or []) if t.strip()] or DEFAULT_TITLES
    searcher = make_searcher(control)
    seen: set[str] = set()
    yielded = 0
    try:
        for query in build_queries(params, searcher.honors_site):
            empty = 0
            for page in range(MAX_PAGES_PER_QUERY):
                if not await control.checkpoint():
                    return
                emit("status", text=f"LinkedIn (via Google): {query} — page {page + 1}, {yielded} people so far…")
                try:
                    results = await searcher.search(query, start=page * 10)
                except SearchBlocked as exc:
                    raise RuntimeError(str(exc)) from exc
                if not results:
                    break
                new = 0
                for r in results:
                    person = parse_profile(r, titles)
                    if not person or not _matches(person, titles, params):
                        continue
                    # The same person can come back with and without their profile link.
                    keys = {person["linkedin"].lower(), f"{person['name']}|{person['company'] or ''}".lower()}
                    if keys & seen:
                        continue
                    seen |= keys
                    new += 1
                    yielded += 1
                    yield person
                    if yielded >= max_results:
                        return
                empty = 0 if new else empty + 1
                if empty >= EMPTY_PAGES_TO_STOP:
                    break
    finally:
        await searcher.close()
