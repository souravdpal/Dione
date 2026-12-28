---
name: Web search and page reader
description: Search the web across metasearch engines, find images/news/videos/books, and extract focused text from selected public pages.
mode: all
---

Use this skill when a query needs live web results, image URLs, recent news, videos, book metadata, or a focused excerpt from a page. Search queries are capped at 256 characters and search result counts at 90. `search_text` queries several engines in parallel (DuckDuckGo, Brave, Mojeek, Yahoo, Startpage, DuckDuckGo HTML, and the Wikipedia API), merges duplicate pages, prefers recent and authoritative sources, and caches results for 10 minutes. Results are compact; answer with their facts and link them as `[Title](exact_url)`. Image search defaults to a multi-engine backend (`all`, including Bing) for broader results. When a source page is relevant, call `fetch_site` with the URL and a short `focus` question; it returns selected text rather than the full page. For large image requests, preserve the user's subject and qualifiers and pass their requested count (up to 90) to `search_images`.

## Function: search_text
Search the web for text results containing titles, URLs, and snippets.

Arguments:
- `query` (string): search query, up to 256 characters.
- `max_results` (integer, optional): number of results between 1 and 90 (default: `10`).
- `region` (string, optional): region code such as `wt-wt`, `us-en`, or `in-en` (default: `"us-en"`).
- `safesearch` (string, optional): filter level (`"on"`, `"moderate"`, `"off"`, default: `"moderate"`).
- `timelimit` (string or null, optional): recency filter (`"d"`, `"w"`, `"m"`, `"y"`, default: `null`).
- `backend` (string, optional): `"all"` or `"auto"` fans out across every engine; a single engine is `"duckduckgo"`, `"brave"`, `"mojeek"`, `"yahoo"`, `"startpage"`, or `"wikipedia"` (default: `"all"`).

Returns: an object with `ok`, `query`, `count`, optional `cached`, and `results` (`title`, `url`, `domain`, `snippet` of up to 260 characters), or an error. At most three results come from one domain.

## Function: search_images
Search free image providers in parallel (the ddgs image engines plus Wikimedia Commons) and return deduplicated, filtered full-resolution image URLs. Logos, icons, sprites, tiny or extreme-aspect images, and repeated copies are dropped, and providers are interleaved so one engine cannot fill the page. Commons joins only unfiltered searches because it has no size, layout, or recency filters. In chat, Dione routes this call through its vision pipeline, which also remembers images already shown in the conversation.

Arguments:
- `query` (string): search query, up to 256 characters.
- `max_results` (integer, optional): number of results between 1 and 90 (default: `10`).
- `region` (string, optional): region code (default: `"wt-wt"`).
- `safesearch` (string, optional): filter level (`"on"`, `"moderate"`, `"off"`, default: `"moderate"`).
- `timelimit` (string or null, optional): recency filter (`"d"`, `"w"`, `"m"`, `"y"`, default: `null`).
- `size` (string or null, optional): image size (`"Small"`, `"Medium"`, `"Large"`, `"Wallpaper"`, default: `null`).
- `type_image` (string or null, optional): image format/type (`"photo"`, `"clipart"`, `"gif"`, `"transparent"`, `"line"`, default: `null`).
- `layout` (string or null, optional): aspect layout (`"Square"`, `"Tall"`, `"Wide"`, default: `null`).
- `backend` (string, optional): ddgs image backend (`"all"`, `"bing"`, `"duckduckgo"`, or `"auto"`; default: `"all"`).
- `min_width` (integer, optional): drop images narrower than this when the width is known, 0-8000 (default: `400`).
- `min_height` (integer, optional): drop images shorter than this when the height is known, 0-8000 (default: `300`).
- `exclude_urls` (list of strings or null, optional): image URLs already shown, up to 500; they are skipped (default: `null`).
- `exclude_domains` (list of strings or null, optional): source domains to skip, up to 50 (default: `null`).

Returns `{ok, query, count, providers, results}` where `providers` maps each provider to its raw hit count and each result has `title`, `image`, `thumbnail`, `source_url`, `width`, `height`, `provider`, and, for Commons, `license`.

## Function: fetch_site
Fetch a public web page and return a short, relevant text extract plus a few page links. Use this after search when the user wants detail from a particular result, and set `focus` to the question or topic to extract. The fetch excludes scripts and navigation, caps the response body at 1.5 MB, and limits returned text to 8,000 characters.

Arguments:
- `url` (string): public HTTP or HTTPS page URL.
- `focus` (string, optional): question or topic used to select relevant paragraphs (up to 500 characters; default: `""`).
- `max_chars` (integer, optional): returned extract character cap from 500 to 8,000 (default: `4000`).
- `max_links` (integer, optional): page links to include from 0 to 20 (default: `8`).

Returns: an object with `ok`, final `url`, `title`, the page's `published`/`modified` dates, `site_name`, and `description` when it declares them, selected `extracts`, bounded `links`, character count, and truncation status, or an error.

## Function: search_news
Search recent news articles with source, date, URL, and summary.

Arguments:
- `query` (string): search query, up to 256 characters.
- `max_results` (integer, optional): number of results between 1 and 90 (default: `10`).
- `region` (string, optional): region code (default: `"wt-wt"`).
- `safesearch` (string, optional): filter level (`"on"`, `"moderate"`, `"off"`, default: `"moderate"`).
- `timelimit` (string or null, optional): recency filter (`"d"`, `"w"`, `"m"`, `"y"`, default: `null`).
- `backend` (string, optional): search backend (default: `"auto"`).

Returns: an object with `ok`, `query`, `count`, and `results` (`title`, `url`, `source`, `date`, `snippet`, `image`), or an error.

## Function: search_videos
Search for videos with URL, publisher, duration, and description.

Arguments:
- `query` (string): search query, up to 256 characters.
- `max_results` (integer, optional): number of results between 1 and 90 (default: `10`).
- `region` (string, optional): region code (default: `"wt-wt"`).
- `safesearch` (string, optional): filter level (`"on"`, `"moderate"`, `"off"`, default: `"moderate"`).
- `timelimit` (string or null, optional): recency filter (`"d"`, `"w"`, `"m"`, `"y"`, default: `null`).
- `backend` (string, optional): search backend (default: `"auto"`).

Returns: an object with `ok`, `query`, `count`, and `results` (`title`, `url`, `publisher`, `duration`, `published`, `description`), or an error.

## Function: search_books
Search for books with title, author, publisher, and URL.

Arguments:
- `query` (string): search query, up to 256 characters.
- `max_results` (integer, optional): number of results between 1 and 90 (default: `10`).
- `backend` (string, optional): search backend (default: `"auto"`).

Returns: an object with `ok`, `query`, `count`, and `results` (`title`, `author`, `publisher`, `info`, `url`, `thumbnail`), or an error.
