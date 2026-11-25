"""Collects a business's email and phone number from everything we know about it online.

1. Its website: home page (footer included), then contact pages (see email_finder.inspect_site).
2. When the listed "website" is really a social page (e.g. a Facebook page), that page is read
   instead. If the page names the business's real website, that site is crawled too.
3. When the website is missing an email or phone but links a Facebook page, the page fills the gap.

Only Facebook pages show contact details to logged-out visitors (in their "Intro" box);
Instagram, LinkedIn, X and TikTok show a login wall, so they are recorded as links only.
"""

import asyncio
import random
import re
import sys
from urllib.parse import urlparse

import httpx

from email_finder import BrowserFetcher, _clean_phone, _emails_in, inspect_site

SOCIAL_HOSTS = {
    "facebook": ("facebook.com", "fb.com", "fb.me"),
    "instagram": ("instagram.com",),
    "linkedin": ("linkedin.com",),
    "twitter": ("twitter.com", "x.com"),
    "tiktok": ("tiktok.com",),
    "youtube": ("youtube.com", "youtu.be"),
    "whatsapp": ("wa.me", "whatsapp.com"),
    "linktree": ("linktr.ee",),
}
# Where the Facebook "Intro" box ends.
INTRO_END_RE = re.compile(r"\n\s*(Photos|See all photos|Featured|Posts|Reels)\s*\n", re.IGNORECASE)
INTRO_PHONE_RE = re.compile(r"^\+?[\d(][\d\s()\-.]{6,20}\d$")
# Links in an Intro box that are not the business's own website.
NOT_A_WEBSITE = (
    "google.com", "g.page", "goo.gl", "g.co", "maps.app.goo.gl", "bit.ly", "tinyurl.com", "linktr.ee",
    "wa.link", "forms.gle", "youtube.com", "youtu.be", "play.google.com", "apps.apple.com", "daraz.pk",
)
INTRO_DOMAIN_RE = re.compile(r"^(?:https?://)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(/\S*)?$", re.IGNORECASE)


def social_network(url: str | None) -> str | None:
    """'facebook', 'instagram', … when the URL is a social/profile page, else None."""
    if not url:
        return None
    host = urlparse(url if "://" in url else "https://" + url).netloc.lower()
    host = host.split(":")[0]
    for network, hosts in SOCIAL_HOSTS.items():
        if any(host == h or host.endswith("." + h) for h in hosts):
            return network
    return None


# Facebook limits how many pages a logged-out visitor may open. Pages are opened one at a time with a
# pause, and once Facebook answers with its login wall it is left alone for the rest of the run.
FACEBOOK_PAUSE_SECONDS = (2.0, 4.0)
_facebook_lock = asyncio.Lock()
_facebook = {"blocked": False}


def _is_login_wall(text: str) -> bool:
    head = text[:400].lower()
    return "intro" not in text.lower() and ("log in" in head or "log into facebook" in head)


async def facebook_contacts(browser: BrowserFetcher, url: str) -> dict:
    """Email, phone and website shown in a public Facebook page's Intro box."""
    found = {"email": None, "phone": None, "website": None}
    async with _facebook_lock:
        if _facebook["blocked"]:
            return found
        page = await browser.page(url)
        await asyncio.sleep(random.uniform(*FACEBOOK_PAUSE_SECONDS))
        if page and page.text and _is_login_wall(page.text):
            _facebook["blocked"] = True
            print("Facebook is showing its login wall; skipping Facebook pages for the rest of this run.", file=sys.stderr)
            return found
    if not page or page.status >= 400 or not page.text:
        return found
    text = page.text.replace("\r", "")
    start = text.find("\nIntro")
    if start < 0:
        start = text.find("Intro")
    if start < 0:  # a page without an Intro box
        return found
    intro = text[start : start + 2000]
    end = INTRO_END_RE.search(intro, 6)
    if end:
        intro = intro[: end.start()]

    emails = _emails_in(intro)
    found["email"] = emails[0] if emails else None
    for line in (l.strip() for l in intro.split("\n")):
        if not line:
            continue
        if not found["phone"] and INTRO_PHONE_RE.match(line):
            found["phone"] = _clean_phone(line)
            continue
        domain = INTRO_DOMAIN_RE.match(line)
        if not found["website"] and domain and "@" not in line and not social_network(line):
            host = domain.group(1).lower()
            if any(host == h or host.endswith("." + h) for h in NOT_A_WEBSITE):
                continue
            # e.g. "zsmtrust.com" — skip things like "4.5" or "Education.Page"
            if re.search(r"\.[a-z]{2,}$", host):
                found["website"] = "https://" + domain.group(1).lower() + (domain.group(2) or "")
    return found


async def gather_contacts(
    http: httpx.AsyncClient,
    website: str,
    want_email: bool,
    want_phone: bool,
    browser: BrowserFetcher | None,
) -> dict:
    """Returns {"email", "phone", "audit", "socials", "website"}.

    "website" is the business's real website when `website` was a social page that names one,
    otherwise None (keep the listed website).
    """
    email = phone = real_website = None
    audit = None
    socials: dict = {}

    network = social_network(website)
    if network:
        socials[network] = website
        if network == "facebook" and browser and (want_email or want_phone):
            fb = await facebook_contacts(browser, website)
            email, phone, real_website = fb["email"], fb["phone"], fb["website"]
        if real_website:
            # The real site's own-domain email beats the (often gmail) one on Facebook.
            site = await inspect_site(http, real_website, want_email=want_email, want_phone=want_phone and not phone, browser=browser)
            site_domain = urlparse(real_website).netloc.lower().removeprefix("www.")
            site_email = site["email"]
            if site_email and (site_email.split("@", 1)[1].endswith(site_domain) or not email):
                email = site_email
            phone = phone or site["phone"]
            audit = site["audit"]
            socials = {**site["socials"], **socials}
        return {
            "email": email if want_email else None,
            "phone": phone if want_phone else None,
            "audit": audit,
            "socials": socials,
            "website": real_website,
        }

    site = await inspect_site(http, website, want_email=want_email, want_phone=want_phone, browser=browser)
    email, phone, audit, socials = site["email"], site["phone"], site["audit"], site["socials"]
    # Still missing something: the business's Facebook page often lists it.
    facebook = socials.get("facebook")
    if browser and facebook and ((want_email and not email) or (want_phone and not phone)):
        fb = await facebook_contacts(browser, facebook)
        email = email or (fb["email"] if want_email else None)
        phone = phone or (fb["phone"] if want_phone else None)
    return {"email": email, "phone": phone, "audit": audit, "socials": socials, "website": None}
