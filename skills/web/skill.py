"""Bounded web search and page extraction functions for the shared skill bridge."""

from html.parser import HTMLParser
import ipaddress
import re
import socket
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from ddgs import DDGS


ALLOWED_SAFESEARCH = {"on", "moderate", "off"}
ALLOWED_TIMELIMIT = {"d", "w", "m", "y"}
TEXT_BACKENDS = {"auto", "all", "duckduckgo", "brave", "mojeek", "yahoo", "startpage", "wikipedia"}
ALLOWED_IMAGE_SIZES = {"Small", "Medium", "Large", "Wallpaper"}
ALLOWED_IMAGE_TYPES = {"photo", "clipart", "gif", "transparent", "line"}
ALLOWED_IMAGE_LAYOUTS = {"Square", "Tall", "Wide"}

MAX_QUERY_LEN = 256
MAX_RESULTS_CAP = 90
IMAGE_BACKENDS = {"auto", "all", "bing", "duckduckgo"}


def _validate_common(query: str, max_results: int, safesearch: str, timelimit: str | None) -> tuple[str, int, str, str | None]:
    if not isinstance(query, str) or not query.strip() or len(query) > MAX_QUERY_LEN:
        raise ValueError(f"Provide a non-empty query of at most {MAX_QUERY_LEN} characters.")
    if not isinstance(max_results, int) or isinstance(max_results, bool) or not (1 <= max_results <= MAX_RESULTS_CAP):
        raise ValueError(f"max_results must be an integer between 1 and {MAX_RESULTS_CAP}.")
    if safesearch not in ALLOWED_SAFESEARCH:
        raise ValueError(f"safesearch must be one of {sorted(ALLOWED_SAFESEARCH)}.")
    if timelimit is not None and timelimit not in ALLOWED_TIMELIMIT:
        raise ValueError(f"timelimit must be None or one of {sorted(ALLOWED_TIMELIMIT)}.")
    return query.strip(), max_results, safesearch, timelimit


import concurrent.futures as _cf
import datetime as _dt
import json as _json
import os as _os
import re as _re
import time as _time
import urllib.parse as _up
from pathlib import Path as _Path

import requests as _req
from lxml import html as _lhtml

# ddgs text engines fanned out for backend "all"/"auto". Each runs as its own request so one
# slow or blocked engine cannot hold back the rest.
_TEXT_ENGINES = ("duckduckgo", "brave", "mojeek", "yahoo", "startpage")
_FANOUT_DEADLINE = 9.0
_CACHE_TTL = 600.0
_CACHE_MAX_ENTRIES = 80
_CACHE_FILE = "search-cache.json"
_AUTH_DOMAINS = (
    "wikipedia.org", "github.com", "stackoverflow.com", "developer.mozilla.org",
    "python.org", "tiobe.com", "pypl.github.io", "reuters.com", "apnews.com",
    "bbc.com", "bbc.co.uk", "arxiv.org", "npmjs.com", "pypi.org", "docs.",
    "nature.com", "who.int", "worldbank.org", "statista.com", "ourworldindata.org",
)
_LOW_QUALITY_DOMAINS = (
    "pinterest.", "facebook.com", "instagram.com", "tiktok.com", "quora.com",
    "answers.com", "scribd.com", "coursehero.com", "slideshare.net", "msn.com",
)
_RECENCY_HINT = _re.compile(
    r"\b(latest|current|today|now|recent|most|top|best|ranking|index|graph|stats|percentage|price|version|release|news|trend|202[0-9])\b",
    _re.I,
)
_UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36"}
# Wikimedia rejects browser-like agents without contact details (HTTP 403).
_WIKI_UA = {"User-Agent": "DioneAssistant/1.0 (self-hosted research assistant; https://www.mediawiki.org/wiki/API:Etiquette)"}


def _canon_url(url: str) -> str:
    try:
        u = _up.urlsplit(url.strip())
        q = [(k, v) for k, v in _up.parse_qsl(u.query) if not k.lower().startswith(("utm_", "ref", "fbclid", "gclid"))]
        host = u.netloc.lower().removeprefix("www.").removeprefix("m.")
        return _up.urlunsplit(("https", host, u.path.rstrip("/") or "/", _up.urlencode(sorted(q)), ""))
    except Exception:
        return url.strip()


def _domain_of(url: str) -> str:
    try:
        return _up.urlsplit(url).netloc.lower().removeprefix("www.")
    except Exception:
        return ""


def _cache_path() -> _Path | None:
    """Per-user cache inside the skill output folder; each call is a new process, so memory cannot hold it."""
    base = _os.environ.get("HINA_OUTPUT_DIR", "").strip()
    return _Path(base) / _CACHE_FILE if base else None


def _cache_load() -> dict:
    path = _cache_path()
    if not path or not path.is_file():
        return {}
    try:
        data = _json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}
    now = _time.time()
    return {k: v for k, v in data.items() if isinstance(v, list) and len(v) == 2 and now - float(v[0]) < _CACHE_TTL} if isinstance(data, dict) else {}


def _cache_get(key: str) -> list[dict] | None:
    entry = _cache_load().get(key)
    return entry[1] if entry else None


def _cache_put(key: str, results: list[dict]) -> None:
    path = _cache_path()
    if not path:
        return
    try:
        entries = _cache_load()
        entries[key] = [_time.time(), results]
        newest = dict(sorted(entries.items(), key=lambda item: item[1][0], reverse=True)[:_CACHE_MAX_ENTRIES])
        tmp = path.with_suffix(f".{_os.getpid()}.tmp")
        tmp.write_text(_json.dumps(newest, ensure_ascii=False), encoding="utf-8")
        _os.chmod(tmp, 0o600)
        _os.replace(tmp, path)
    except Exception:
        pass


def _run_ddgs(q: str, region: str, safe: str, time_cap: str | None, limit: int, backend: str) -> list[dict]:
    try:
        with DDGS(timeout=6) as ddgs:
            raw = list(ddgs.text(query=q, region=region, safesearch=safe, timelimit=time_cap, max_results=limit, backend=backend))
        return [{"title": str(x.get("title", "")), "url": str(x.get("href", "")), "snippet": str(x.get("body", "")), "engine": backend} for x in raw if x.get("href")]
    except Exception:
        return []


def _run_ddg_html(q: str, limit: int, time_cap: str | None = None) -> list[dict]:
    try:
        data = {"q": q, **({"df": time_cap} if time_cap else {})}
        r = _req.post("https://html.duckduckgo.com/html/", data=data, headers=_UA, timeout=6)
        if r.status_code != 200:
            return []
        tree = _lhtml.fromstring(r.text)
        out = []
        for node in tree.cssselect(".result")[:limit]:
            if "result--ad" in (node.get("class") or ""):
                continue
            a = node.cssselect(".result__a")
            if not a:
                continue
            href = a[0].get("href", "")
            if "uddg=" in href:
                href = _up.parse_qs(_up.urlsplit(href).query).get("uddg", [href])[0]
            sn = node.cssselect(".result__snippet")
            out.append({
                "title": " ".join(a[0].text_content().split()),
                "url": href,
                "snippet": " ".join(sn[0].text_content().split()) if sn else "",
                "engine": "duckduckgo-html",
            })
        return out
    except Exception:
        return []


def _run_wikipedia(q: str, limit: int = 3) -> list[dict]:
    try:
        r = _req.get(
            "https://en.wikipedia.org/w/api.php",
            params={"action": "query", "list": "search", "srsearch": q, "format": "json", "srlimit": limit},
            headers=_WIKI_UA, timeout=5,
        )
        if r.status_code != 200:
            return []
        out = []
        for it in r.json().get("query", {}).get("search", []):
            title = it.get("title", "")
            if not title:
                continue
            snip = _re.sub(r"<[^>]+>", "", it.get("snippet", ""))
            url = f"https://en.wikipedia.org/wiki/{_up.quote(title.replace(' ', '_'))}"
            out.append({"title": f"{title} — Wikipedia", "url": url, "snippet": " ".join(snip.split()), "engine": "wikipedia"})
        return out
    except Exception:
        return []


def _score_hit(item: dict, tokens: set[str], year: int, wants_recent: bool) -> float:
    text = f"{item['title']} {item['snippet']}".lower()
    dom = item["domain"]
    score = sum(2.0 for t in tokens if t in text)
    score += sum(1.0 for t in tokens if t in item["title"].lower())
    # Results found by several engines are more likely to be the canonical page.
    score += 1.2 * (len(item["engines"]) - 1)
    if str(year) in text:
        score += 3.5 if wants_recent else 1.0
    elif str(year - 1) in text:
        score += 1.5 if wants_recent else 0.5
    elif wants_recent and _re.search(r"\b20(?:0[0-9]|1[0-9]|2[0-3])\b", text):
        score -= 2.0
    # Encyclopedia pages rarely answer "latest/best/current" questions, so they lose the authority bonus there.
    if (dom.endswith((".gov", ".edu")) or ".gov." in dom or any(d in dom for d in _AUTH_DOMAINS)) and not (wants_recent and dom.endswith(("wikipedia.org", "grokipedia.com"))):
        score += 2.5
    if any(d in dom for d in _LOW_QUALITY_DOMAINS):
        score -= 1.5
    if len(item["snippet"]) < 30:
        score -= 1.0
    return score


def _fanout_tasks(ex, clean_query: str, recent_query: str, region: str, safe: str, time_cap: str | None, limit: int, backend: str):
    if backend not in {"all", "auto"}:
        return [ex.submit(_run_ddgs, clean_query, region, safe, time_cap, limit, backend)]
    tasks = [ex.submit(_run_ddgs, recent_query if engine in {"duckduckgo", "brave"} else clean_query, region, safe, time_cap, limit, engine) for engine in _TEXT_ENGINES]
    # ddgs "auto" retries engines internally, which rescues queries when single engines are rate limited.
    tasks.append(ex.submit(_run_ddgs, clean_query, region, safe, time_cap, limit, "auto"))
    tasks.append(ex.submit(_run_ddg_html, recent_query, limit, time_cap))
    tasks.append(ex.submit(_run_wikipedia, clean_query, 3))
    return tasks


def search_text(
    query: str,
    max_results: int = 10,
    region: str = "us-en",
    safesearch: str = "moderate",
    timelimit: str | None = None,
    backend: str = "all",
) -> dict:
    """Parallel multi-engine web search with recency anchor, dedupe, authority ranking, and compact snippets."""
    try:
        clean_query, limit, safe, time_cap = _validate_common(query, max_results, safesearch, timelimit)
        if backend not in TEXT_BACKENDS:
            raise ValueError(f"backend must be one of {sorted(TEXT_BACKENDS)}.")
        if not isinstance(region, str) or not _re.fullmatch(r"[a-z]{2}-[a-z]{2}", region):
            raise ValueError("region must look like 'us-en' or 'wt-wt'.")
        year = _dt.datetime.now().year
        cache_key = f"{clean_query.lower()}|{region}|{safe}|{time_cap or ''}|{limit}|{backend}"
        cached = _cache_get(cache_key)
        if cached is not None:
            return {"ok": True, "query": clean_query, "count": len(cached), "cached": True, "results": cached}

        wants_recent = bool(_RECENCY_HINT.search(clean_query))
        recent_query = f"{clean_query} {year}" if wants_recent and not _re.search(r"\b20[0-9]{2}\b", clean_query) else clean_query

        gathered: list[dict] = []
        ex = _cf.ThreadPoolExecutor(max_workers=9)
        try:
            tasks = _fanout_tasks(ex, clean_query, recent_query, region, safe, time_cap, limit, backend)
            done, _pending = _cf.wait(tasks, timeout=_FANOUT_DEADLINE)
            for fut in done:
                try:
                    gathered.extend(fut.result())
                except Exception:
                    pass
        finally:
            ex.shutdown(wait=False, cancel_futures=True)

        # Canonical dedupe (same URL, or same title on the same site), tracking which engines agreed.
        by_url: dict[str, dict] = {}
        by_title: dict[str, str] = {}
        for it in gathered:
            url = str(it.get("url", "")).strip()
            title = " ".join(str(it.get("title", "")).split())
            if not url or not title or not url.startswith(("http://", "https://")):
                continue
            cu = _canon_url(url)
            domain = _domain_of(url)
            title_key = f"{domain}|{title.lower()}"
            existing_key = cu if cu in by_url else by_title.get(title_key)
            if existing_key:
                existing = by_url[existing_key]
                existing["engines"].add(it.get("engine", ""))
                snippet = " ".join(str(it.get("snippet", "")).split())
                if len(snippet) > len(existing["snippet"]):
                    existing["snippet"] = snippet
                continue
            by_url[cu] = {"title": title, "url": url, "domain": domain, "snippet": " ".join(str(it.get("snippet", "")).split()), "engines": {it.get("engine", "")}}
            by_title[title_key] = cu

        tokens = {t for t in _re.findall(r"[a-z0-9]{3,}", clean_query.lower())}
        scored = sorted(by_url.values(), key=lambda x: _score_hit(x, tokens, year, wants_recent), reverse=True)
        ranked: list[dict] = []
        per_domain: dict[str, int] = {}
        for item in scored:
            if per_domain.get(item["domain"], 0) >= 3:
                continue
            per_domain[item["domain"]] = per_domain.get(item["domain"], 0) + 1
            snippet = item["snippet"]
            if len(snippet) > 260:
                snippet = snippet[:257].rstrip() + "…"
            ranked.append({"title": item["title"], "url": item["url"], "domain": item["domain"], "snippet": snippet})
            if len(ranked) >= limit:
                break
        if ranked:
            _cache_put(cache_key, ranked)
        return {"ok": True, "query": clean_query, "count": len(ranked), "results": ranked}
    except Exception as error:
        return {"ok": False, "error": str(error)}


_IMAGE_JUNK = _re.compile(
    r"(?:^|[/_.-])(?:logo|icon|favicon|sprite|avatar-default|placeholder|blank|spacer|banner-ad|badge|emoji|thumb-default)(?:[/_.-]|$)",
    _re.I,
)


def _run_ddgs_images(q: str, region: str, safe: str, time_cap: str | None, size, type_image, layout, limit: int, backend: str) -> list[dict]:
    try:
        with DDGS(timeout=8) as ddgs:
            raw = list(ddgs.images(query=q, region=region, safesearch=safe, timelimit=time_cap, size=size,
                                   type_image=type_image, layout=layout, max_results=limit, backend=backend))
        return [{
            "title": str(item.get("title", "")),
            "image": str(item.get("image", "")),
            "thumbnail": str(item.get("thumbnail", "")),
            "source_url": str(item.get("url", "")),
            "width": item.get("width"),
            "height": item.get("height"),
            "provider": f"ddgs:{backend}",
        } for item in raw if item.get("image")]
    except Exception:
        return []


def _run_commons_images(q: str, limit: int) -> list[dict]:
    """Free, keyless Wikimedia Commons file search with direct URLs and dimensions."""
    try:
        r = _req.get(
            "https://commons.wikimedia.org/w/api.php",
            params={
                "action": "query", "format": "json", "generator": "search", "gsrnamespace": 6,
                "gsrsearch": f"{q} filetype:bitmap", "gsrlimit": min(limit, 30),
                "prop": "imageinfo", "iiprop": "url|size|mime|extmetadata", "iiurlwidth": 640,
            },
            headers=_WIKI_UA, timeout=6,
        )
        if r.status_code != 200:
            return []
        pages = sorted(r.json().get("query", {}).get("pages", {}).values(), key=lambda page: page.get("index", 0))
        out = []
        for page in pages:
            info = (page.get("imageinfo") or [{}])[0]
            if not str(info.get("mime", "")).startswith("image/") or not info.get("url"):
                continue
            meta = info.get("extmetadata") or {}
            title = _re.sub(r"<[^>]+>", "", str((meta.get("ObjectName") or {}).get("value", "")))
            title = title or str(page.get("title", "")).removeprefix("File:").rsplit(".", 1)[0]
            out.append({
                "title": " ".join(title.split()),
                "image": info["url"],
                "thumbnail": info.get("thumburl") or info["url"],
                "source_url": info.get("descriptionurl") or info["url"],
                "width": info.get("width"),
                "height": info.get("height"),
                "provider": "wikimedia-commons",
                "license": _re.sub(r"<[^>]+>", "", str((meta.get("LicenseShortName") or {}).get("value", ""))) or None,
            })
        return out
    except Exception:
        return []


def _image_is_junk(item: dict, min_width: int, min_height: int) -> bool:
    url = item["image"]
    path = _up.urlsplit(url).path.lower()
    if _IMAGE_JUNK.search(path) or path.endswith((".svg", ".ico")):
        return True
    if path.rsplit(".", 1)[-1] in {"html", "htm", "php", "asp", "aspx", "js", "css", "json"}:
        return True
    width, height = item.get("width"), item.get("height")
    if isinstance(width, int) and isinstance(height, int) and width and height:
        if width < min_width or height < min_height:
            return True
        if max(width, height) / max(1, min(width, height)) > 4.5:
            return True
    return False


def search_images(
    query: str,
    max_results: int = 10,
    region: str = "wt-wt",
    safesearch: str = "moderate",
    timelimit: str | None = None,
    size: str | None = None,
    type_image: str | None = None,
    layout: str | None = None,
    backend: str = "all",
    min_width: int = 400,
    min_height: int = 300,
    exclude_urls: list[str] | None = None,
    exclude_domains: list[str] | None = None,
) -> dict:
    """Search free image providers in parallel and return deduplicated, filtered full-resolution image URLs."""
    try:
        clean_query, limit, safe, time_cap = _validate_common(query, max_results, safesearch, timelimit)
        if size is not None and size not in ALLOWED_IMAGE_SIZES:
            raise ValueError(f"size must be None or one of {sorted(ALLOWED_IMAGE_SIZES)}.")
        if type_image is not None and type_image not in ALLOWED_IMAGE_TYPES:
            raise ValueError(f"type_image must be None or one of {sorted(ALLOWED_IMAGE_TYPES)}.")
        if layout is not None and layout not in ALLOWED_IMAGE_LAYOUTS:
            raise ValueError(f"layout must be None or one of {sorted(ALLOWED_IMAGE_LAYOUTS)}.")
        if backend not in IMAGE_BACKENDS:
            raise ValueError(f"backend must be one of {sorted(IMAGE_BACKENDS)}.")
        for name, value in (("min_width", min_width), ("min_height", min_height)):
            if not isinstance(value, int) or isinstance(value, bool) or not (0 <= value <= 8000):
                raise ValueError(f"{name} must be an integer between 0 and 8000.")
        seen_urls = {_canon_url(str(url)) for url in (exclude_urls or [])[:500] if isinstance(url, str)}
        blocked = tuple(str(domain).lower().removeprefix("www.") for domain in (exclude_domains or [])[:50] if isinstance(domain, str) and domain.strip())

        # Commons has no layout, size, or recency filters, so it only joins unfiltered searches.
        use_commons = not (size or type_image not in (None, "photo") or layout or time_cap)
        fetch = min(MAX_RESULTS_CAP, limit + 12)
        statuses: dict[str, int] = {}
        merged: list[dict] = []
        with _cf.ThreadPoolExecutor(max_workers=2) as ex:
            futures = {ex.submit(_run_ddgs_images, clean_query, region, safe, time_cap, size, type_image, layout, fetch, backend): "ddgs"}
            if use_commons:
                futures[ex.submit(_run_commons_images, clean_query, min(30, fetch))] = "wikimedia-commons"
            try:
                for future in _cf.as_completed(futures, timeout=_FANOUT_DEADLINE + 3):
                    batch = future.result() or []
                    statuses[futures[future]] = len(batch)
                    merged.extend(batch)
            except _cf.TimeoutError:
                pass

        results: list[dict] = []
        seen_titles: set[tuple[str, str]] = set()
        for item in merged:
            key = _canon_url(item["image"])
            if key in seen_urls:
                continue
            domain = _domain_of(item["source_url"] or item["image"])
            if blocked and any(domain == b or domain.endswith(f".{b}") for b in blocked):
                continue
            if _image_is_junk(item, min_width, min_height):
                continue
            # The same long title on the same site is almost always one image at several sizes.
            title_key = (_re.sub(r"\W+", " ", item["title"].lower()).strip(), domain)
            if len(title_key[0]) > 12 and title_key in seen_titles:
                continue
            seen_urls.add(key)
            seen_titles.add(title_key)
            results.append({k: v for k, v in item.items() if v is not None})
        # Interleave providers so a single engine cannot fill the whole page.
        by_provider: dict[str, list[dict]] = {}
        for item in results:
            by_provider.setdefault(item["provider"].split(":")[0], []).append(item)
        interleaved: list[dict] = []
        while any(by_provider.values()) and len(interleaved) < limit:
            for bucket in by_provider.values():
                if bucket and len(interleaved) < limit:
                    interleaved.append(bucket.pop(0))
        if not interleaved and not any(statuses.values()):
            return {"ok": False, "error": "Every image provider failed or returned nothing.", "providers": statuses}
        return {"ok": True, "query": clean_query, "count": len(interleaved), "providers": statuses, "results": interleaved}
    except Exception as error:
        return {"ok": False, "error": str(error)}


_META_KEYS = {
    "article:published_time": "published", "og:published_time": "published", "datepublished": "published",
    "publish-date": "published", "pubdate": "published", "date": "published", "dc.date": "published",
    "article:modified_time": "modified", "og:updated_time": "modified", "datemodified": "modified", "last-modified": "modified",
    "og:site_name": "site_name", "application-name": "site_name",
    "description": "description", "og:description": "description",
}


class _PageText(HTMLParser):
    """Keep readable text blocks, headings, and a small set of useful links."""

    _skip_tags = {"script", "style", "noscript", "svg", "nav", "footer", "header", "form", "iframe"}
    _block_tags = {"p", "li", "h1", "h2", "h3", "h4", "blockquote", "article", "section"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.skip_depth = 0
        self.block_depth = 0
        self.current: list[str] = []
        self.blocks: list[str] = []
        self.title = ""
        self.in_title = False
        self.title_parts: list[str] = []
        self.links: list[tuple[str, str]] = []
        self.link_text: list[str] | None = None
        self.link_url = ""
        self.meta: dict[str, str] = {}

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in self._skip_tags:
            self.skip_depth += 1
        if self.skip_depth:
            return
        if tag == "meta":
            key = str(attrs.get("property") or attrs.get("name") or attrs.get("itemprop") or "").strip().lower()
            content = " ".join(str(attrs.get("content") or "").split())[:500]
            if key in _META_KEYS and content and _META_KEYS[key] not in self.meta:
                self.meta[_META_KEYS[key]] = content
        if tag == "title":
            self.in_title = True
        if tag in self._block_tags:
            if self.current:
                self._flush()
            self.block_depth += 1
        if tag == "a" and attrs.get("href"):
            self.link_text = []
            self.link_url = attrs["href"]

    def handle_endtag(self, tag):
        if self.skip_depth:
            if tag in self._skip_tags:
                self.skip_depth = max(0, self.skip_depth - 1)
            return
        if tag == "title":
            self.in_title = False
            self.title = " ".join("".join(self.title_parts).split())[:300]
        if tag == "a" and self.link_text is not None:
            label = " ".join("".join(self.link_text).split())
            if label and self.link_url:
                self.links.append((label[:160], self.link_url[:2048]))
            self.link_text = None
            self.link_url = ""
        if tag in self._block_tags and self.block_depth:
            self.block_depth -= 1
            self._flush()

    def handle_data(self, data):
        if self.skip_depth:
            return
        clean = " ".join(data.split())
        if not clean:
            return
        if self.in_title:
            self.title_parts.append(clean)
        if self.block_depth:
            self.current.append(clean)
        elif len(clean) > 35:
            self.current.append(clean)
            self._flush()
        if self.link_text is not None:
            self.link_text.append(clean)

    def _flush(self):
        text = " ".join(" ".join(self.current).split())
        if len(text) >= 35 and (not self.blocks or text != self.blocks[-1]):
            self.blocks.append(text[:1800])
        self.current.clear()


def _validate_fetch_url(raw_url: str) -> str:
    if not isinstance(raw_url, str) or len(raw_url) > 2048:
        raise ValueError("url must be an HTTP or HTTPS URL up to 2048 characters.")
    parts = urlsplit(raw_url.strip())
    if parts.scheme not in {"http", "https"} or not parts.hostname or parts.username or parts.password:
        raise ValueError("Only public HTTP and HTTPS pages can be fetched.")
    host = parts.hostname.lower().rstrip(".")
    if host == "localhost" or host.endswith((".localhost", ".local")):
        raise ValueError("Private and local website addresses are blocked.")
    try:
        addresses = [ipaddress.ip_address(host)]
    except ValueError:
        try:
            addresses = [ipaddress.ip_address(item[4][0]) for item in socket.getaddrinfo(host, parts.port or (443 if parts.scheme == "https" else 80), type=socket.SOCK_STREAM)]
        except OSError as error:
            raise ValueError(f"Could not resolve website host: {error}") from error
    if not addresses or any(not address.is_global for address in addresses):
        raise ValueError("Private and local website addresses are blocked.")
    return parts.geturl()


class _PublicRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        _validate_fetch_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _rank_page_blocks(blocks: list[str], focus: str, limit: int) -> list[dict]:
    terms = {term.lower() for term in re.findall(r"[\w'-]{3,}", focus)}
    ranked = []
    for order, block in enumerate(blocks):
        words = {word.lower() for word in re.findall(r"[\w'-]{3,}", block)}
        score = len(terms & words) / max(1, len(terms)) if terms else 0
        ranked.append((score, order, block))
    if terms:
        ranked = [item for item in ranked if item[0] > 0]
    ranked.sort(key=lambda item: (-item[0], item[1]))
    return [{"text": block, "relevance": round(score, 3)} for score, _, block in ranked[:limit]]


def fetch_site(url: str, focus: str = "", max_chars: int = 4000, max_links: int = 8) -> dict:
    """Fetch one public page and return only focused, bounded text and links."""
    try:
        target = _validate_fetch_url(url)
        if not isinstance(focus, str) or len(focus) > 500:
            raise ValueError("focus must be 500 characters or fewer.")
        if not isinstance(max_chars, int) or isinstance(max_chars, bool) or not 500 <= max_chars <= 8000:
            raise ValueError("max_chars must be between 500 and 8000.")
        if not isinstance(max_links, int) or isinstance(max_links, bool) or not 0 <= max_links <= 20:
            raise ValueError("max_links must be between 0 and 20.")

        opener = build_opener(_PublicRedirects())
        request = Request(target, headers={"User-Agent": "Mozilla/5.0 (compatible; HinaPageReader/1.0)", "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9"})
        try:
            response = opener.open(request, timeout=7)
        except HTTPError as error:
            response = error
        with response:
            final_url = _validate_fetch_url(response.geturl())
            if getattr(response, "status", 200) != 200:
                raise ValueError(f"Website returned HTTP {response.status}.")
            content_type = response.headers.get_content_type().lower()
            if content_type not in {"text/html", "application/xhtml+xml", "text/plain"}:
                raise ValueError(f"This page returned {content_type}; only HTML and plain text are supported.")
            body = response.read(1_500_001)
            if len(body) > 1_500_000:
                body = body[:1_500_000]
            charset = response.headers.get_content_charset() or "utf-8"
        source = body.decode(charset, errors="replace")
        parser = _PageText()
        parser.feed(source)
        parser._flush()
        extracts = _rank_page_blocks(parser.blocks, focus, 80)
        selected: list[dict] = []
        used = 0
        for item in extracts:
            text = item["text"][:max_chars - used]
            if not text:
                break
            selected.append({**item, "text": text})
            used += len(text)
            if used >= max_chars:
                break
        links = []
        for label, href in parser.links:
            absolute = urljoin(final_url, href)
            if urlsplit(absolute).scheme in {"http", "https"}:
                links.append({"label": label, "url": absolute})
            if len(links) >= max_links:
                break
        page_meta = {key: parser.meta[key] for key in ("published", "modified", "site_name", "description") if parser.meta.get(key)}
        return {"ok": True, "url": final_url, "title": parser.title, **page_meta, "focus": focus.strip()[:500], "extracts": selected, "links": links, "characters": used, "truncated": bool(parser.blocks and (len(selected) < len(extracts) or used >= max_chars))}
    except Exception as error:
        return {"ok": False, "error": str(error)}


def search_news(
    query: str,
    max_results: int = 10,
    region: str = "wt-wt",
    safesearch: str = "moderate",
    timelimit: str | None = None,
    backend: str = "auto",
) -> dict:
    """Search recent news articles with source, date, URL, and summary."""
    try:
        clean_query, limit, safe, time_cap = _validate_common(query, max_results, safesearch, timelimit)
        with DDGS() as ddgs:
            raw = list(
                ddgs.news(
                    query=clean_query,
                    region=region,
                    safesearch=safe,
                    timelimit=time_cap,
                    max_results=limit,
                    backend=backend,
                )
            )
        results = [
            {
                "title": item.get("title", ""),
                "url": item.get("url", ""),
                "source": item.get("source", ""),
                "date": item.get("date", ""),
                "snippet": item.get("body", ""),
                "image": item.get("image", ""),
            }
            for item in raw
        ]
        return {"ok": True, "query": clean_query, "count": len(results), "results": results}
    except Exception as error:
        return {"ok": False, "error": str(error)}


def search_videos(
    query: str,
    max_results: int = 10,
    region: str = "wt-wt",
    safesearch: str = "moderate",
    timelimit: str | None = None,
    backend: str = "auto",
) -> dict:
    """Search for videos with URL, publisher, duration, and description."""
    try:
        clean_query, limit, safe, time_cap = _validate_common(query, max_results, safesearch, timelimit)
        with DDGS() as ddgs:
            raw = list(
                ddgs.videos(
                    query=clean_query,
                    region=region,
                    safesearch=safe,
                    timelimit=time_cap,
                    max_results=limit,
                    backend=backend,
                )
            )
        results = [
            {
                "title": item.get("title", ""),
                "url": item.get("content", ""),
                "publisher": item.get("publisher", ""),
                "duration": item.get("duration", ""),
                "published": item.get("published", ""),
                "description": item.get("description", ""),
            }
            for item in raw
        ]
        return {"ok": True, "query": clean_query, "count": len(results), "results": results}
    except Exception as error:
        return {"ok": False, "error": str(error)}


def search_books(
    query: str,
    max_results: int = 10,
    backend: str = "auto",
) -> dict:
    """Search for books with title, author, publisher, and URL."""
    try:
        clean_query, limit, _, _ = _validate_common(query, max_results, "moderate", None)
        with DDGS() as ddgs:
            raw = list(
                ddgs.books(
                    query=clean_query,
                    max_results=limit,
                    backend=backend,
                )
            )
        results = [
            {
                "title": item.get("title", ""),
                "author": item.get("author", ""),
                "publisher": item.get("publisher", ""),
                "info": item.get("info", ""),
                "url": item.get("url", ""),
                "thumbnail": item.get("thumbnail", ""),
            }
            for item in raw
        ]
        return {"ok": True, "query": clean_query, "count": len(results), "results": results}
    except Exception as error:
        return {"ok": False, "error": str(error)}
