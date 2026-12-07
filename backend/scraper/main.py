"""Lead scraper entry point, spawned by the Node backend once per search.

Usage: python main.py '<json search params>'
"""

import asyncio
import json
import os
import re
import sys
import warnings
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from contacts import gather_contacts
from decision_makers import _tokens, email_guesses, website_domain
from email_finder import BrowserFetcher, make_client
from protocol import Control, emit, log
from sources import google_maps, google_places, linkedin

ENRICH_CONCURRENCY = 6


def build_query(params: dict) -> str:
    what = " ".join(p for p in (params.get("keyword"), params["niche"]) if p)
    where = ", ".join(p for p in (params.get("city"), params["country"]) if p)
    return f"{what} in {where}"


def guess_city(address: str | None, searched_city: str | None) -> str:
    """Best effort: '12 Main St, Austin, TX 78701, United States' -> 'Austin'."""
    if not address:
        return searched_city or ""
    if searched_city and searched_city.lower() in address.lower():
        return searched_city
    parts = [p.strip() for p in address.split(",")][:-1]  # drop the country
    for part in reversed(parts):
        words = [w for w in part.split() if not re.search(r"\d", w)]
        candidate = re.sub(r"^(Co\.|County)\s+", "", " ".join(words))
        # Skip state codes ("TX") and fragments that were only a postcode.
        if candidate and not re.fullmatch(r"[A-Z]{2,3}", candidate):
            return candidate
    return searched_city or ""


def clean_url(url: str | None) -> str | None:
    """https://domain form (no www), without the utm_* parameters Google appends to listing websites.

    Mirrors normalizeWebsite in backend/src/services/website.js.
    """
    if not url:
        return None
    url = url.strip()
    if "://" not in url:
        url = "https://" + url.lstrip("/")
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        return url
    host = parsed.netloc.lower()
    host = host[4:] if host.startswith("www.") else host
    host = re.sub(r":(80|443)$", "", host)
    query = [
        (k, v) for k, v in parse_qsl(parsed.query)
        if not re.match(r"utm_|fbclid$|gclid$|mibextid$", k, re.IGNORECASE)
    ]
    path = "" if parsed.path == "/" and not query else parsed.path
    return urlunparse(parsed._replace(scheme="https", netloc=host, path=path, query=urlencode(query), fragment=""))


PLACE_ID_RE = re.compile(r"!19s(ChIJ[\w-]+)")


def profile_url(place: dict) -> str | None:
    """Short, stable Google Business Profile link built from the place id when known."""
    place_id = place.get("place_id")
    if not place_id and place.get("url"):
        match = PLACE_ID_RE.search(place["url"])
        place_id = match.group(1) if match else None
    if place_id:
        place["place_id"] = place_id
        return f"https://www.google.com/maps/place/?q=place_id:{place_id}"
    return place.get("url", "").split("?")[0] or None


async def run(params: dict, control: Control) -> None:
    sources = [s for s in (params.get("sources") or ["maps"]) if s in ("maps", "linkedin")] or ["maps"]
    # Each source collects up to maxResults; progress covers all of them.
    progress = {"done": 0, "total": int(params["maxResults"]) * len(sources), "names": []}
    if "maps" in sources:
        await run_maps(params, control, progress)
    if "linkedin" in sources and not control.cancelled:
        await run_linkedin(params, control, progress)
    emit("status", text=f"Done — {progress['done']} leads collected from {' and '.join(progress['names'])}.")


def same_business(a: str, b: str) -> bool:
    """Strict name match for a Maps listing: every word of one name is in the other ("TECH CUBER" is not
    "Cube Tech Global"), or they are the same once spaces are dropped ("Techcuber" = "Tech Cuber")."""
    ta, tb = set(_tokens(a)), set(_tokens(b))
    if not ta or not tb:
        return False
    return ta <= tb or tb <= ta or "".join(_tokens(a)) == "".join(_tokens(b))


async def company_details(maps, http, browser, company: str, city: str, country: str, person_name: str | None = None) -> dict:
    """Phone, website, address, Google profile and rating from Google Maps, then email (and phone) from the website.

    Used for LinkedIn leads, where LinkedIn only gives a person, a title and a company name. Returns only the
    fields that were found.
    """
    found: dict = {}
    listing = await maps.find(company, city or country, lambda listing_name: same_business(listing_name, company))
    if listing:
        found = {
            "mapsName": listing.get("name"),
            "phone": listing.get("phone"),
            "website": clean_url(listing.get("website")),
            "address": listing.get("address"),
            "sourceUrl": profile_url(listing),
            "placeId": listing.get("place_id"),
            "rating": listing.get("rating"),
            "reviewCount": listing.get("reviewCount"),
            "businessStatus": listing.get("businessStatus"),
            "lat": listing.get("lat"),
            "lng": listing.get("lng"),
            "mapsCategory": listing.get("category"),
        }
    website = found.get("website")
    if website:
        site = await gather_contacts(http, website, want_email=True, want_phone=not found.get("phone"), browser=browser)
        found["email"] = site["email"]
        found["phone"] = found.get("phone") or site["phone"]
        found["audit"] = site["audit"]
        found["socials"] = site["socials"]
        found["website"] = clean_url(site["website"]) or website
        if person_name:
            found["emailGuesses"] = email_guesses(person_name, website_domain(found["website"]))
    return {k: v for k, v in found.items() if v not in (None, "", [], {})}


async def run_linkedin(params: dict, control: Control, progress: dict) -> None:
    """One lead per person found: their company is the business, they are its contact.

    LinkedIn shows no phone, email or website, so each company is then looked up on Google Maps and its
    website is crawled, like a Maps lead. People whose company isn't shown are skipped: there is nothing
    to contact them through.
    """
    progress["names"].append("LinkedIn")
    emit("source", source=" + ".join(progress["names"]))
    maps = google_maps.MapsLookup(headless=params.get("headless", True))
    browser = BrowserFetcher()
    skipped = saved = 0
    try:
        async with make_client() as http:
            async for person in linkedin.search(params, int(params["maxResults"]) * 3, control):
                if saved >= int(params["maxResults"]) or not await control.checkpoint():
                    break
                if not person["company"]:
                    skipped += 1
                    continue
                # "Islamabad, Islāmābād, Pakistan" for a Pakistan search: the person's own city, not the one searched.
                searched_city = params.get("city") or ""
                location = person["location"] or ""
                city = searched_city if not location or searched_city.lower() in location.lower() else location.split(",")[0].strip()
                if city.lower() == (params.get("country") or "").lower():
                    city = ""
                emit("status", text=f"Finding phone, website and email for {person['company']} ({person['name']}, {person['headline'] or 'LinkedIn'})…")
                details = await company_details(maps, http, browser, person["company"], city, params["country"], person["name"])
                progress["done"] += 1
                saved += 1
                emit(
                    "lead",
                    lead={
                        "businessName": details.get("mapsName") or person["company"],
                        "category": params["niche"],
                        "country": params["country"],
                        "city": guess_city(details.get("address"), city) if details.get("address") else city,
                        "address": details.get("address") or person["location"],
                        "phone": details.get("phone"),
                        "email": details.get("email"),
                        "website": details.get("website"),
                        "source": "LinkedIn",
                        "placeId": details.get("placeId"),
                        "sourceUrl": details.get("sourceUrl"),
                        "rating": details.get("rating"),
                        "reviewCount": details.get("reviewCount"),
                        "businessStatus": details.get("businessStatus"),
                        "lat": details.get("lat"),
                        "lng": details.get("lng"),
                        "audit": details.get("audit"),
                        "socials": details.get("socials"),
                        "contactName": person["name"],
                        "contactRole": person["headline"],
                        "decisionMaker": {
                            "name": person["name"],
                            "title": person["headline"],
                            "linkedin": person["linkedin"],
                            "email": None,
                            "emailGuesses": details.get("emailGuesses", []),
                        },
                    },
                )
                emit("progress", progress=round(progress["done"] / progress["total"] * 100, 1))
    finally:
        await maps.close()
        await browser.close()
    if skipped:
        log(f"LinkedIn: skipped {skipped} people whose company isn't shown.")


async def run_maps(params: dict, control: Control, progress: dict) -> None:
    max_results = int(params["maxResults"])
    contact_types = set(params.get("contactTypes") or [])
    # "any" | "with" (only businesses that list a website) | "without" (only those that don't).
    website_filter = params.get("websiteFilter") or ("with" if params.get("onlyWithWebsites") else "any")
    # When filtering, let the source keep reading listings until enough of them match.
    source_limit = max_results if website_filter == "any" else None
    query = build_query(params)

    api_key = os.environ.get("GOOGLE_PLACES_API_KEY", "").strip()
    source = params.get("source") or "auto"
    if source == "google_places" and not api_key:
        raise RuntimeError("Lead source is set to Google Places API, but no API key is configured in Settings.")
    if source == "google_places" or (source == "auto" and api_key):
        source_name = "Google Places API"
        places = google_places.search(query, source_limit, api_key, control)
    else:
        source_name = "Google Maps"
        places = google_maps.search(query, source_limit, control, headless=params.get("headless", True))
    progress["names"].append(source_name)
    emit("source", source=" + ".join(progress["names"]))

    emitted = 0
    semaphore = asyncio.Semaphore(ENRICH_CONCURRENCY)
    pending: set[asyncio.Task] = set()
    # Opened only if a site blocks plain requests or needs JavaScript to show its contact details.
    browser = BrowserFetcher()

    async with make_client() as http:

        async def finish_lead(place: dict) -> None:
            nonlocal emitted
            email, audit, socials = None, None, None
            phone = place.get("phone") if "phone" in contact_types else None
            website = place.get("website")
            # Every website gets a quick audit. When emails or phone numbers were requested and the
            # listing doesn't have them, the website and its contact pages are searched, then its
            # Facebook page. A Facebook page listed as the website is read directly, and the real
            # website it names (if any) becomes the lead's website.
            if website:
                async with semaphore:
                    if not control.cancelled:
                        found = await gather_contacts(
                            http,
                            website,
                            want_email="email" in contact_types,
                            want_phone="phone" in contact_types and not phone,
                            browser=browser,
                        )
                        email, audit, socials = found["email"], found["audit"], found["socials"]
                        phone = phone or found["phone"]
                        website = clean_url(found["website"]) or website
            emitted += 1
            progress["done"] += 1
            emit(
                "lead",
                lead={
                    "businessName": place["name"],
                    "category": place.get("category") or params["niche"],
                    "country": params["country"],
                    "city": guess_city(place.get("address"), params.get("city")),
                    "address": place.get("address"),
                    "phone": phone,
                    "email": email,
                    # The website is always kept: it is the lead's main identifier besides the profile.
                    "website": website,
                    "source": source_name,
                    "placeId": place.get("place_id"),
                    "sourceUrl": profile_url(place),
                    "rating": place.get("rating"),
                    "reviewCount": place.get("reviewCount"),
                    "businessStatus": place.get("businessStatus"),
                    "lat": place.get("lat"),
                    "lng": place.get("lng"),
                    "audit": audit,
                    "socials": socials,
                },
            )
            emit("progress", progress=round(progress["done"] / progress["total"] * 100, 1))

        accepted = 0
        skipped = 0
        try:
            async for place in places:
                if not await control.checkpoint():
                    break
                place["website"] = clean_url(place.get("website"))
                if not place.get("name"):
                    continue
                if (website_filter == "with" and not place.get("website")) or (
                    website_filter == "without" and place.get("website")
                ):
                    skipped += 1
                    if skipped % 10 == 0:
                        emit("status", text=f"{accepted} matching businesses so far, {skipped} skipped by the website filter…")
                    continue
                accepted += 1
                task = asyncio.create_task(finish_lead(place))
                pending.add(task)
                task.add_done_callback(pending.discard)
                if accepted >= max_results:
                    break
        finally:
            # Close the source now (e.g. its browser) rather than at interpreter shutdown.
            await places.aclose()

        try:
            if pending:
                emit("status", text="Checking business websites…")
                await asyncio.gather(*pending)
        finally:
            await browser.close()



def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    warnings.filterwarnings("ignore", message="Unverified HTTPS request")

    params = json.loads(sys.argv[1])
    control = Control()
    control.listen()
    try:
        asyncio.run(run(params, control))
    except Exception as exc:  # report to the backend instead of a bare traceback
        log(f"Scraper failed: {exc!r}")
        emit("error", message=str(exc) or exc.__class__.__name__)
        return 1
    return 0


if __name__ == "__main__":
    code = main()
    sys.stdout.flush()
    sys.stderr.flush()
    # The stdin listener thread blocks normal interpreter shutdown on Windows.
    os._exit(code)
