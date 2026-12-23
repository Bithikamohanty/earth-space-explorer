/* =========================================================
   Space Picture Explorer — Earth & Space Explorer

   Data sources (both public, no API key needed):
   - NASA Astronomy Picture of the Day, "APOD Basic" feed:
     https://science.nasa.gov/wp-json/wp/v2/apod-basic
   - NASA Image and Video Library:
     https://images-api.nasa.gov/search

   Security: API text can contain HTML. It is never assigned with
   innerHTML. It is parsed into an inert document with DOMParser and
   only plain text, links (http/https only) and simple formatting are
   rebuilt with createElement / textContent.
   ========================================================= */

"use strict";

/* =========================================================
   Configuration
   ========================================================= */

const APOD_URL = "https://science.nasa.gov/wp-json/wp/v2/apod-basic";
const APOD_FIRST_DATE = "1995-06-16"; // first APOD ever published
// The feed's date_from/date_to filters reject every date format (HTTP 400),
// so dates are located with the documented page/per_page parameters.
// The feed holds roughly one entry per day, newest first.
const APOD_PAGE_SIZE = 10;

const LIBRARY_URL = "https://images-api.nasa.gov/search";
const LIBRARY_DETAILS_URL = "https://images.nasa.gov/details/";
const LIBRARY_PAGE_SIZE = 24;
const LIBRARY_MAX_RESULTS = 10000; // the API refuses to page past this

const FETCH_TIMEOUT_MS = 25000;
const FAVOURITES_KEY = "earth-space-explorer:space-pictures:favourites:v1";
const MAX_FAVOURITES = 500;

// Category shortcuts: each one runs a real search with this query.
const CATEGORIES = [
    { label: "Galaxies", query: "galaxy" },
    { label: "Nebulae", query: "nebula" },
    { label: "Planets", query: "planet" },
    { label: "Earth", query: "earth from space" },
    { label: "Moon", query: "moon" },
    { label: "Mars", query: "mars" },
    { label: "Solar System", query: "solar system" },
    { label: "Sun", query: "sun" },
    { label: "Astronauts", query: "astronaut" },
    { label: "Space Missions", query: "space mission" },
    { label: "Telescopes", query: "telescope" },
    { label: "Black Holes", query: "black hole" },
];

// Video/interactive hosts that APOD embeds and that we allow in an iframe.
const EMBED_HOSTS = ["www.youtube.com", "youtube.com", "www.youtube-nocookie.com", "player.vimeo.com"];

const HEART_PATH = "M12 21s-7.5-4.6-9.6-9.1C.9 8.6 3 5 6.6 5c2 0 3.4 1.1 4.2 2.3h2.4C14 6.1 15.4 5 17.4 5 21 5 23.1 8.6 21.6 11.9 19.5 16.4 12 21 12 21z";

/* =========================================================
   DOM references
   ========================================================= */

const $ = (id) => document.getElementById(id);

const dom = {
    navToggle: $("nav-toggle"),
    nav: $("main-nav"),
    navLinks: document.querySelectorAll(".nav-link"),
    navFavCount: $("nav-fav-count"),
    statApodTotal: $("stat-apod-total"),
    statApodLatest: $("stat-apod-latest"),
    statFavourites: $("stat-favourites"),

    apodCard: $("apod-card"),
    apodMedia: $("apod-media"),
    apodDateLabel: $("apod-date-label"),
    apodType: $("apod-type"),
    apodHeading: $("apod-heading"),
    apodCredit: $("apod-credit"),
    apodExplanation: $("apod-explanation"),
    apodMore: $("apod-more"),
    apodFav: $("apod-fav"),
    apodSource: $("apod-source"),
    apodHd: $("apod-hd"),
    apodPrev: $("apod-prev"),
    apodNext: $("apod-next"),
    apodLatest: $("apod-latest"),
    apodDate: $("apod-date"),
    apodNotice: $("apod-notice"),
    apodError: $("apod-error"),
    apodErrorText: $("apod-error-text"),
    apodRetry: $("apod-retry"),

    searchForm: $("search-form"),
    searchInput: $("search-input"),
    mediaSelect: $("media-select"),
    searchButton: $("search-button"),
    clearButton: $("clear-button"),
    categories: $("categories"),
    resultsStatus: $("results-status"),
    galleryGrid: $("gallery-grid"),
    galleryEmpty: $("gallery-empty"),
    galleryEmptyText: $("gallery-empty-text"),
    galleryError: $("gallery-error"),
    galleryErrorText: $("gallery-error-text"),
    galleryRetry: $("gallery-retry"),
    loadMore: $("load-more"),

    favGrid: $("favourites-grid"),
    favEmpty: $("favourites-empty"),
    favNotice: $("favourites-notice"),
    favClear: $("clear-favourites"),

    detail: $("detail"),
    detailClose: $("detail-close"),
    detailMedia: $("detail-media"),
    detailNav: $("detail-nav"),
    detailPrev: $("detail-prev"),
    detailNext: $("detail-next"),
    detailPosition: $("detail-position"),
    detailType: $("detail-type"),
    detailTitle: $("detail-title"),
    detailDate: $("detail-date"),
    detailCreator: $("detail-creator"),
    detailCenter: $("detail-center"),
    detailId: $("detail-id"),
    detailDescription: $("detail-description"),
    detailKeywords: $("detail-keywords"),
    detailFav: $("detail-fav"),
    detailSource: $("detail-source"),
    detailOriginal: $("detail-original"),

    toast: $("toast"),
};

/* =========================================================
   General helpers
   ========================================================= */

class ApiError extends Error {
    constructor(message, { status = null, kind = "api" } = {}) {
        super(message);
        this.name = "ApiError";
        this.status = status;
        this.kind = kind;
    }
}

function isAbort(error) {
    return error && error.name === "AbortError";
}

/**
 * Fetch JSON with a timeout, an optional caller AbortSignal and
 * friendly error messages for HTTP errors, network failures and
 * malformed JSON. Resolves to { data, headers }.
 */
async function fetchJson(url, { signal } = {}) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, FETCH_TIMEOUT_MS);
    const forwardAbort = () => controller.abort();
    if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener("abort", forwardAbort, { once: true });
    }

    try {
        const response = await fetch(url, { signal: controller.signal });
        const text = await response.text();
        let data = null;
        let parseFailed = false;
        try {
            data = text ? JSON.parse(text) : null;
        } catch {
            parseFailed = true;
        }

        if (!response.ok) {
            const reason = data && (data.reason || data.message);
            throw new ApiError(describeStatus(response.status, reason), { status: response.status });
        }
        if (parseFailed || data == null) {
            throw new ApiError("NASA sent a response that couldn't be read (it wasn't valid JSON).", { kind: "parse" });
        }
        return { data, headers: response.headers };
    } catch (error) {
        if (error instanceof ApiError) throw error;
        if (isAbort(error)) {
            if (timedOut) throw new ApiError("NASA's server took too long to respond. Please try again.", { kind: "timeout" });
            throw error; // superseded by a newer request: callers ignore it
        }
        if (!navigator.onLine) {
            throw new ApiError("You appear to be offline. Check your internet connection and try again.", { kind: "network" });
        }
        throw new ApiError("Couldn't reach NASA's servers. Check your connection and try again.", { kind: "network" });
    } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener("abort", forwardAbort);
    }
}

function describeStatus(status, reason) {
    if (status === 400 && reason) return `NASA couldn't run that request: ${reason}`;
    if (status === 404) return "NASA couldn't find what was requested (404).";
    if (status === 429) return "Too many requests were sent to NASA. Please wait a minute and try again.";
    if (status >= 500) return `NASA's server had a problem (error ${status}). Please try again shortly.`;
    return reason ? `NASA returned an error (${status}): ${reason}` : `NASA returned an error (${status}).`;
}

/** Return an absolute http(s) URL, or null for anything else (javascript:, data:, mailto:…). */
function safeUrl(value, base = "https://science.nasa.gov/") {
    if (typeof value !== "string" || !value.trim()) return null;
    try {
        const url = new URL(value.trim(), base);
        if (url.protocol !== "http:" && url.protocol !== "https:") return null;
        return url.href;
    } catch {
        return null;
    }
}

/** Safe URL for a media asset: NASA hosts are upgraded to https; plain http is refused. */
function safeAssetUrl(value) {
    const href = safeUrl(value);
    if (!href) return null;
    const url = new URL(href);
    if (url.protocol === "http:") {
        if (!url.hostname.endsWith("nasa.gov")) return null;
        url.protocol = "https:";
    }
    return url.href;
}

const htmlParser = new DOMParser();

/** Parse HTML into an inert document (no scripts run, no resources load). */
function parseHtml(html) {
    return htmlParser.parseFromString(`<!doctype html><body>${typeof html === "string" ? html : ""}</body>`, "text/html");
}

/** Text content of an HTML fragment, with entities decoded and whitespace tidied. */
function plainText(html) {
    if (html == null) return "";
    const text = parseHtml(String(html)).body.textContent || "";
    return text.replace(/[ \t ]+/g, " ").replace(/\s*\n\s*\n\s*/g, "\n\n").trim();
}

const RICH_KEEP = new Set(["strong", "b", "em", "i", "sup", "sub"]);
const RICH_DROP = new Set(["script", "style", "iframe", "img", "video", "audio", "object", "embed", "svg", "noscript", "template", "form", "input", "button", "select", "textarea", "link", "meta"]);

/**
 * Rebuild an HTML fragment from trusted-by-construction nodes:
 * text, safe links and a few inline formatting tags.
 */
function appendRichText(container, html) {
    const doc = parseHtml(html);
    copyNodes(doc.body, container);
}

function copyNodes(source, target) {
    source.childNodes.forEach((node) => {
        if (node.nodeType === Node.TEXT_NODE) {
            target.append(document.createTextNode(node.textContent));
            return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;

        const tag = node.tagName.toLowerCase();
        if (RICH_DROP.has(tag)) return;

        if (tag === "br") {
            target.append(document.createElement("br"));
            return;
        }
        if (tag === "a") {
            const href = safeUrl(node.getAttribute("href"));
            if (href) {
                const link = document.createElement("a");
                link.href = href;
                link.target = "_blank";
                link.rel = "noopener noreferrer";
                copyNodes(node, link);
                target.append(link);
            } else {
                copyNodes(node, target);
            }
            return;
        }
        if (RICH_KEEP.has(tag)) {
            const element = document.createElement(tag);
            copyNodes(node, element);
            target.append(element);
            return;
        }
        if (tag === "p" || tag === "div") {
            if (target.childNodes.length) {
                target.append(document.createElement("br"), document.createElement("br"));
            }
            copyNodes(node, target);
            return;
        }
        copyNodes(node, target);
    });
}

const DAY_MS = 86400000;

function parseIsoDate(iso) {
    const [y, m, d] = iso.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
}

function daysBetween(fromIso, toIso) {
    return Math.round((parseIsoDate(toIso) - parseIsoDate(fromIso)) / DAY_MS);
}

function addDays(iso, days) {
    return new Date(parseIsoDate(iso) + days * DAY_MS).toISOString().slice(0, 10);
}

function isIsoDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    return new Date(parseIsoDate(value)).toISOString().slice(0, 10) === value;
}

function formatDate(value, style = "medium") {
    if (!value) return "Unknown date";
    const date = isIsoDate(value) ? new Date(parseIsoDate(value)) : new Date(value);
    if (Number.isNaN(date.getTime())) return "Unknown date";
    const options = style === "long"
        ? { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }
        : { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" };
    return date.toLocaleDateString("en-GB", options);
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

let toastTimer = null;
function showToast(message) {
    dom.toast.textContent = message;
    dom.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
        dom.toast.hidden = true;
    }, 2800);
}

function heartIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", HEART_PATH);
    svg.append(path);
    return svg;
}

function missingMedia(message, poster) {
    const wrap = document.createElement("div");
    wrap.className = poster ? "media-poster" : "";
    if (poster) {
        const img = document.createElement("img");
        img.src = poster;
        img.alt = "";
        img.addEventListener("error", () => img.remove());
        wrap.append(img);
    }
    const box = document.createElement("div");
    box.className = "media-missing";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 48 48");
    svg.setAttribute("aria-hidden", "true");
    const rect = document.createElementNS("http://www.w3.org/2000/svg", "path");
    rect.setAttribute("d", "M6 10h36v28H6zM6 32l10-10 8 8 6-6 12 12M30 18a3 3 0 1 0 0.01 0");
    svg.append(rect);
    const text = document.createElement("p");
    text.textContent = message;
    box.append(svg, text);
    wrap.append(box);
    return wrap;
}

/* =========================================================
   APOD: data
   ========================================================= */

const apod = {
    pages: new Map(),     // page number → normalized entries
    byDate: new Map(),    // date → entry
    total: null,
    totalPages: null,
    latest: null,
    current: null,
    requestId: 0,
    lastAction: null,     // for "Try again"
};

function isPlaceholderImage(url) {
    // Old entries point hdurl at a generic NASA thumbnail instead of the picture.
    return typeof url === "string" && /cosmic-origins\/images\/misc\/news-thumbnail/i.test(url);
}

function allowedEmbed(src) {
    const href = safeUrl(src, "https://science.nasa.gov/");
    if (!href) return null;
    const url = new URL(href);
    url.protocol = "https:";
    const host = url.hostname.toLowerCase();
    if (EMBED_HOSTS.includes(host) || host.endsWith(".nasa.gov")) return url.href;
    return null;
}

/** The video id from a YouTube embed URL, or null for any other URL. */
function getYouTubeId(src) {
    try {
        const url = new URL(src);
        if (!/(^|\.)youtube(-nocookie)?\.com$/i.test(url.hostname)) return null;
        const match = url.pathname.match(/^\/embed\/([\w-]{6,20})$/);
        return match ? match[1] : null;
    } catch {
        return null;
    }
}

/** Thumbnail plus a "Watch on YouTube" link, for when the player can't be embedded. */
function youTubeLinkCard(id, title) {
    const card = missingMedia(
        "This video can't play inside a page opened from a file. Watch it on YouTube, or open the site with Live Server to play it here.",
        `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    );
    const link = document.createElement("a");
    link.className = "button button-primary";
    link.href = `https://www.youtube.com/watch?v=${id}`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Watch on YouTube";
    link.setAttribute("aria-label", `Watch “${title}” on YouTube (opens in a new tab)`);
    card.querySelector(".media-missing").append(link);
    return card;
}

/** NASA's image service can resize APOD pictures; GIFs are left alone (animations). */
function apodSized(src, width) {
    if (!src) return null;
    try {
        const url = new URL(src);
        if (url.hostname !== "assets.science.nasa.gov" || /\.gif$/i.test(url.pathname)) return src;
        if (url.pathname.startsWith("/content/dam/")) {
            url.pathname = url.pathname.replace("/content/dam/", "/dynamicimage/assets/");
        } else if (!url.pathname.startsWith("/dynamicimage/")) {
            return src;
        }
        url.search = `?w=${width}&fit=clip`;
        return url.href;
    } catch {
        return src;
    }
}

function cleanExplanation(html) {
    let text = typeof html === "string" ? html : "";
    text = text.replace(/^\s*<(strong|b)>\s*Explanation:?\s*<\/\1>\s*/i, "").replace(/^\s*Explanation:\s*/i, "");
    // Drop the "Tomorrow's picture: …" teaser that ends each explanation.
    text = text.split(/(?:<br\s*\/?>\s*)*<(?:strong|b)>\s*Tomorrow[’']?s picture:?/i)[0];
    return text.trim();
}

/** Turn one raw APOD feed entry into the shape the page uses. */
function normalizeApod(raw) {
    if (!raw || typeof raw !== "object" || !isIsoDate(raw.date)) return null;

    const doc = parseHtml(raw.basic_html);
    const imgSrc = safeAssetUrl(doc.querySelector("img[src]")?.getAttribute("src"));
    const iframeSrc = doc.querySelector("iframe[src]")?.getAttribute("src");
    const videoFile = safeAssetUrl(
        doc.querySelector("video source[src]")?.getAttribute("src") || doc.querySelector("video[src]")?.getAttribute("src"),
    );
    const hd = isPlaceholderImage(raw.hdurl) ? null : safeAssetUrl(raw.hdurl);
    const type = String(raw.media_type || "").toLowerCase();

    let media;
    if (type === "video" || type === "iframe") {
        const embed = allowedEmbed(iframeSrc);
        if (videoFile && /\.(mp4|webm|m4v|mov)$/i.test(new URL(videoFile).pathname)) {
            media = { kind: "video", src: videoFile, poster: hd };
        } else if (embed) {
            media = { kind: "embed", src: embed, poster: hd, interactive: type === "iframe" };
        } else {
            media = { kind: "none", poster: hd };
        }
    } else if (imgSrc || hd) {
        media = { kind: "image", src: imgSrc || hd, full: hd || imgSrc };
    } else {
        media = { kind: "none", poster: null };
    }

    const title = plainText(raw.title) || "Untitled";
    let alt = plainText(raw.alt);
    if (!alt || /^see explanation/i.test(alt)) alt = title;

    return {
        date: raw.date,
        title,
        type: type || "unknown",
        media,
        alt,
        explanationHtml: cleanExplanation(raw.explanation),
        creditHtml: typeof raw.copyright === "string" && raw.copyright.trim() ? raw.copyright
            : typeof raw.credit === "string" ? raw.credit : "",
        permalink: safeUrl(raw.permalink) || safeUrl(raw.url) || "https://science.nasa.gov/apod/",
    };
}

async function getApodPage(page) {
    if (apod.pages.has(page)) return apod.pages.get(page);
    const params = new URLSearchParams({ per_page: String(APOD_PAGE_SIZE), page: String(page) });
    const { data, headers } = await fetchJson(`${APOD_URL}?${params}`);
    if (!Array.isArray(data)) {
        throw new ApiError("NASA's APOD feed returned data in an unexpected format.", { kind: "parse" });
    }

    const total = Number(headers.get("X-WP-Total"));
    const totalPages = Number(headers.get("X-WP-TotalPages"));
    if (Number.isFinite(total) && total > 0) apod.total = total;
    if (Number.isFinite(totalPages) && totalPages > 0) apod.totalPages = totalPages;

    const items = data.map(normalizeApod).filter(Boolean).sort((a, b) => (a.date < b.date ? 1 : -1));
    items.forEach((entry) => apod.byDate.set(entry.date, entry));
    apod.pages.set(page, items);
    return items;
}

/**
 * Find the APOD entry for a date.
 *  mode "exact": the entry for that date, or { status: "missing", newer, older }
 *  mode "older": that date or the nearest earlier entry
 *  mode "newer": that date or the nearest later entry
 * Pages are estimated from the number of days since the latest entry
 * (about one entry per day) and corrected until the date is bracketed.
 */
async function locateApod(target, mode = "exact") {
    if (apod.byDate.has(target)) return { status: "found", entry: apod.byDate.get(target) };
    if (!apod.latest) await getApodPage(1);
    if (target > apod.latest.date) return mode === "older" ? { status: "found", entry: apod.latest } : { status: "after" };

    const W = APOD_PAGE_SIZE;
    const lastPage = apod.totalPages || Infinity;
    const resolve = (newer, older) => {
        if (mode === "older") return older ? { status: "found", entry: older } : { status: "before" };
        if (mode === "newer") return newer ? { status: "found", entry: newer } : { status: "after" };
        return { status: "missing", newer, older };
    };

    let estimate = Math.max(0, daysBetween(target, apod.latest.date));
    for (let attempt = 0; attempt < 14; attempt += 1) {
        const page = clamp(Math.floor(estimate / W) + 1, 1, lastPage);
        const items = await getApodPage(page);

        if (!items.length) {
            if (page === 1) throw new ApiError("NASA's APOD feed returned no entries.");
            estimate = (Math.min(page, apod.totalPages || page) - 2) * W;
            continue;
        }

        const newest = items[0].date;
        const oldest = items[items.length - 1].date;

        if (target > newest) {
            const above = apod.pages.get(page - 1);
            if (above && above.length && target < above[above.length - 1].date) {
                return resolve(above[above.length - 1], items[0]);
            }
            estimate = Math.max(0, Math.min((page - 1) * W - 1, (page - 1) * W - daysBetween(newest, target)));
            continue;
        }

        if (target < oldest) {
            if (page >= lastPage || items.length < W) return resolve(items[items.length - 1], null);
            const below = apod.pages.get(page + 1);
            if (below && below.length && target > below[0].date) {
                return resolve(items[items.length - 1], below[0]);
            }
            estimate = Math.max(page * W, (page - 1) * W + items.length - 1 + daysBetween(target, oldest));
            continue;
        }

        const exact = items.find((entry) => entry.date === target);
        if (exact) return { status: "found", entry: exact };
        const older = items.find((entry) => entry.date < target);
        const newer = [...items].reverse().find((entry) => entry.date > target);
        return resolve(newer, older);
    }
    throw new ApiError("That date couldn't be found in NASA's APOD archive. Please try again.");
}

/* =========================================================
   APOD: rendering and navigation
   ========================================================= */

function setApodBusy(busy) {
    dom.apodCard.setAttribute("aria-busy", String(busy));
    [dom.apodPrev, dom.apodNext, dom.apodLatest, dom.apodDate].forEach((control) => {
        control.disabled = busy;
    });
    if (!busy) updateApodControls();
}

function updateApodControls() {
    const current = apod.current;
    if (!current || !apod.latest) return;
    dom.apodPrev.disabled = current.date <= APOD_FIRST_DATE;
    dom.apodNext.disabled = current.date >= apod.latest.date;
    dom.apodLatest.disabled = current.date === apod.latest.date;
    dom.apodDate.disabled = false;
    dom.apodDate.max = apod.latest.date;
    dom.apodDate.value = current.date;
}

function showApodNotice(message, choices = []) {
    dom.apodNotice.replaceChildren(document.createTextNode(message));
    choices.forEach(({ label, date }) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "button button-ghost button-small";
        button.textContent = label;
        button.addEventListener("click", () => goToApodDate(date));
        dom.apodNotice.append(document.createElement("br"), button);
    });
    dom.apodNotice.hidden = false;
}

function hideApodNotice() {
    dom.apodNotice.hidden = true;
    dom.apodNotice.replaceChildren();
}

function showApodError(error, retry) {
    apod.lastAction = retry;
    dom.apodErrorText.textContent = error.message || "Something went wrong.";
    dom.apodError.hidden = false;
    if (!apod.current) {
        dom.apodMedia.replaceChildren(missingMedia("The picture couldn't be loaded."));
        dom.apodHeading.textContent = "Astronomy Picture unavailable";
        dom.apodDateLabel.textContent = "—";
        dom.apodType.textContent = "—";
    }
}

/** Run an APOD request, ignoring results from requests that were superseded. */
async function runApodRequest(task, retry) {
    const id = ++apod.requestId;
    setApodBusy(true);
    dom.apodError.hidden = true;
    try {
        const result = await task();
        if (id !== apod.requestId) return;
        return result;
    } catch (error) {
        if (id !== apod.requestId || isAbort(error)) return;
        console.warn(error);
        showApodError(error, retry);
    } finally {
        if (id === apod.requestId) setApodBusy(false);
    }
}

async function loadLatestApod() {
    await runApodRequest(async () => {
        apod.pages.clear();
        apod.byDate.clear();
        const items = await getApodPage(1);
        if (!items.length) throw new ApiError("NASA's APOD feed returned no entries.");
        apod.latest = items[0];
        renderApodStats();
        hideApodNotice();
        renderApod(items[0]);
    }, loadLatestApod);
}

async function goToApodDate(date) {
    if (!isIsoDate(date)) {
        showApodNotice("Please choose a valid date.");
        return;
    }
    if (date < APOD_FIRST_DATE) {
        showApodNotice(`The Astronomy Picture of the Day began on ${formatDate(APOD_FIRST_DATE, "long")}. Please pick a later date.`,
            [{ label: "Show the first picture", date: APOD_FIRST_DATE }]);
        updateApodControls();
        return;
    }
    await runApodRequest(async () => {
        const result = await locateApod(date, "exact");
        if (result.status === "found") {
            hideApodNotice();
            renderApod(result.entry);
        } else if (result.status === "after") {
            showApodNotice(`There's no picture for ${formatDate(date, "long")} yet. The latest is from ${formatDate(apod.latest.date, "long")}.`,
                [{ label: "Show the latest picture", date: apod.latest.date }]);
        } else {
            const choices = [];
            if (result.older) choices.push({ label: `Previous: ${formatDate(result.older.date)}`, date: result.older.date });
            if (result.newer) choices.push({ label: `Next: ${formatDate(result.newer.date)}`, date: result.newer.date });
            showApodNotice(`NASA's archive has no Astronomy Picture for ${formatDate(date, "long")}.`, choices);
        }
    }, () => goToApodDate(date));
}

async function stepApod(direction) {
    const current = apod.current;
    if (!current) return;
    const target = addDays(current.date, direction);
    await runApodRequest(async () => {
        const result = await locateApod(target, direction < 0 ? "older" : "newer");
        if (result.status === "found") {
            hideApodNotice();
            renderApod(result.entry);
        } else {
            showApodNotice(direction < 0 ? "This is the earliest picture in NASA's archive." : "This is the latest picture.");
        }
    }, () => stepApod(direction));
}

function renderApodStats() {
    if (apod.total) dom.statApodTotal.textContent = apod.total.toLocaleString("en-GB");
    if (apod.latest) dom.statApodLatest.textContent = formatDate(apod.latest.date);
}

function renderApod(entry) {
    apod.current = entry;
    dom.apodError.hidden = true;

    dom.apodDateLabel.textContent = formatDate(entry.date, "long");
    dom.apodDateLabel.setAttribute("datetime", entry.date);
    dom.apodType.textContent = entry.media.kind === "image" ? "Image"
        : entry.media.interactive ? "Interactive"
            : entry.media.kind === "none" ? (entry.type === "image" ? "Image" : "Video") : "Video";
    dom.apodHeading.textContent = entry.title;

    // Credit / copyright exactly as NASA provides it (links kept, HTML rebuilt safely)
    dom.apodCredit.replaceChildren();
    if (plainText(entry.creditHtml)) {
        const label = document.createElement("strong");
        label.textContent = "Credit & copyright: ";
        dom.apodCredit.append(label);
        appendRichText(dom.apodCredit, entry.creditHtml);
        dom.apodCredit.hidden = false;
    } else {
        dom.apodCredit.hidden = true;
    }

    dom.apodExplanation.replaceChildren();
    dom.apodExplanation.classList.remove("is-expanded", "is-short");
    if (plainText(entry.explanationHtml)) {
        appendRichText(dom.apodExplanation, entry.explanationHtml);
    } else {
        dom.apodExplanation.textContent = "NASA hasn't provided an explanation for this entry.";
    }
    dom.apodMore.setAttribute("aria-expanded", "false");
    dom.apodMore.textContent = "Read full explanation";
    requestAnimationFrame(() => {
        const overflowing = dom.apodExplanation.scrollHeight > dom.apodExplanation.clientHeight + 4;
        dom.apodExplanation.classList.toggle("is-short", !overflowing);
        dom.apodMore.hidden = !overflowing;
    });

    dom.apodSource.href = entry.permalink;
    if (entry.media.kind === "image" && entry.media.full) {
        dom.apodHd.href = entry.media.full;
        dom.apodHd.hidden = false;
    } else {
        dom.apodHd.hidden = true;
    }

    renderApodMedia(entry);
    const item = apodToItem(entry);
    dom.apodFav.dataset.favId = item.id;
    dom.apodFav.disabled = false;
    syncFavouriteButton(dom.apodFav, favourites.has(item.id));
    updateApodControls();
}

function renderApodMedia(entry) {
    const { media } = entry;
    const container = dom.apodMedia;
    container.replaceChildren();

    if (media.kind === "image") {
        const link = document.createElement("a");
        link.className = "zoom-link";
        link.href = media.full;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.setAttribute("aria-label", `${entry.title} — open full-resolution image in a new tab`);
        const img = document.createElement("img");
        img.alt = entry.alt;
        img.decoding = "async";
        img.fetchPriority = "high";
        const sized = apodSized(media.src, 1600);
        img.src = sized;
        img.addEventListener("error", () => {
            if (img.src !== media.src) {
                img.src = media.src; // resizing service failed: use the original
            } else {
                container.replaceChildren(missingMedia("NASA's image file couldn't be loaded."));
            }
        });
        link.append(img);
        container.append(link);
        return;
    }

    if (media.kind === "video") {
        const video = document.createElement("video");
        video.controls = true;
        video.preload = "metadata";
        video.playsInline = true;
        if (media.poster) video.poster = apodSized(media.poster, 1600);
        video.setAttribute("aria-label", entry.title);
        const source = document.createElement("source");
        source.src = media.src;
        video.append(source);
        video.addEventListener("error", () => {
            container.replaceChildren(missingMedia("This video couldn't be played here. Use “View on NASA” to watch it.", media.poster));
        }, true);
        container.append(video);
        return;
    }

    if (media.kind === "embed") {
        // YouTube refuses embeds that arrive without a Referer header (its "Error 153").
        // A page opened straight from disk (file://) has no origin to send, so offer the
        // video's own thumbnail and a link to watch it on YouTube instead.
        const youTubeId = getYouTubeId(media.src);
        if (youTubeId && window.location.protocol === "file:") {
            container.append(youTubeLinkCard(youTubeId, entry.title));
            return;
        }

        const frame = document.createElement("iframe");
        frame.className = "embed";
        frame.src = media.src;
        frame.title = `${media.interactive ? "Interactive view" : "Video"}: ${entry.title}`;
        frame.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen";
        frame.referrerPolicy = "strict-origin-when-cross-origin";
        frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox");
        container.append(frame);
        return;
    }

    const message = entry.type === "image"
        ? "NASA's feed has no image file for this entry."
        : "This entry's media can't be shown here. Use “View on NASA” to see it.";
    container.append(missingMedia(message, media.poster ? apodSized(media.poster, 1200) : null));
}

/** Convert an APOD entry into the common card/favourite item shape. */
function apodToItem(entry) {
    const { media } = entry;
    const still = media.kind === "image" ? media.src : media.poster;
    return {
        id: `apod-${entry.date}`,
        source: "apod",
        nasaId: `APOD ${entry.date}`,
        title: entry.title,
        description: plainText(entry.explanationHtml),
        date: entry.date,
        mediaType: media.kind === "image" ? "image" : entry.type === "iframe" ? "interactive" : entry.type === "image" ? "image" : "video",
        thumb: still ? apodSized(still, 640) : null,
        large: still ? apodSized(still, 1600) : null,
        original: media.kind === "image" ? media.full : null,
        link: entry.permalink,
        creator: plainText(entry.creditHtml),
        center: "Astronomy Picture of the Day",
        keywords: [],
        collection: null,
    };
}

/* =========================================================
   NASA Image and Video Library: data
   ========================================================= */

const search = {
    query: "",
    media: "image",
    page: 0,
    totalHits: 0,
    hasMore: false,
    items: [],
    ids: new Set(),
    requestId: 0,
    controller: null,
    loading: false,
    lastAction: null,
};

/** Turn one search result into the common item shape (null if unusable). */
function normalizeLibraryItem(raw) {
    const data = Array.isArray(raw?.data) ? raw.data[0] : null;
    if (!data || typeof data.nasa_id !== "string" || !data.nasa_id.trim()) return null;

    const links = Array.isArray(raw.links) ? raw.links.filter((l) => l && typeof l.href === "string") : [];
    const preview = links.find((l) => l.rel === "preview" && l.render === "image") || links.find((l) => l.render === "image");
    const bySuffix = (suffix) => links.find((l) => l.href.includes(suffix))?.href;
    const canonical = links.find((l) => l.rel === "canonical")?.href;
    const keywords = Array.isArray(data.keywords)
        ? data.keywords.filter((k) => typeof k === "string" && k.trim()).map((k) => k.trim()).slice(0, 12)
        : [];

    const nasaId = data.nasa_id.trim();
    return {
        id: nasaId,
        source: "library",
        nasaId,
        title: plainText(data.title) || nasaId,
        description: plainText(data.description || data.description_508 || ""),
        date: typeof data.date_created === "string" ? data.date_created : null,
        mediaType: typeof data.media_type === "string" ? data.media_type : "unknown",
        thumb: safeAssetUrl(preview?.href),
        large: safeAssetUrl(bySuffix("~large.") || bySuffix("~medium.") || preview?.href),
        original: safeAssetUrl(canonical),
        link: LIBRARY_DETAILS_URL + encodeURIComponent(nasaId),
        creator: plainText(data.photographer || data.secondary_creator || ""),
        center: plainText(data.center || ""),
        keywords,
        collection: safeAssetUrl(raw.href),
    };
}

function buildSearchUrl(query, media, page) {
    const params = new URLSearchParams({
        q: query,
        media_type: media,
        page: String(page),
        page_size: String(LIBRARY_PAGE_SIZE),
    });
    return `${LIBRARY_URL}?${params}`;
}

/* =========================================================
   Gallery: searching and rendering
   ========================================================= */

function setSearchLoading(loading, append) {
    search.loading = loading;
    dom.galleryGrid.setAttribute("aria-busy", String(loading));
    dom.searchButton.disabled = loading && !append;
    dom.loadMore.disabled = loading;
    dom.loadMore.textContent = loading && append ? "Loading…" : "Load more";
}

function showSkeletons(count) {
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < count; i += 1) {
        const card = document.createElement("div");
        card.className = "card is-skeleton";
        card.setAttribute("aria-hidden", "true");
        const thumb = document.createElement("div");
        thumb.className = "card-thumb";
        const body = document.createElement("div");
        body.className = "card-body";
        const l1 = document.createElement("div");
        l1.className = "sk-line";
        const l2 = document.createElement("div");
        l2.className = "sk-line short";
        body.append(l1, l2);
        card.append(thumb, body);
        fragment.append(card);
    }
    dom.galleryGrid.append(fragment);
}

function removeSkeletons() {
    dom.galleryGrid.querySelectorAll(".is-skeleton").forEach((node) => node.remove());
}

function updateCategoryButtons() {
    dom.categories.querySelectorAll(".category").forEach((button) => {
        const active = button.dataset.query === search.query.toLowerCase();
        button.setAttribute("aria-pressed", String(active));
    });
}

function mediaLabel(media) {
    return media === "video" ? "videos" : media === "image" ? "images" : "images and videos";
}

function renderResultsStatus() {
    dom.resultsStatus.replaceChildren();
    if (!search.query) return;
    const shown = document.createElement("strong");
    shown.textContent = search.items.length.toLocaleString("en-GB");
    const total = document.createElement("strong");
    total.textContent = search.totalHits.toLocaleString("en-GB");
    const query = document.createElement("strong");
    query.textContent = `“${search.query}”`;
    dom.resultsStatus.append(
        "Showing ", shown, " of ", total, ` NASA ${mediaLabel(search.media)} for `, query,
    );
}

/**
 * Run a search. A new search aborts the previous request and a request id
 * guarantees an older response can never overwrite newer results.
 */
async function runSearch(query, { append = false } = {}) {
    const trimmed = query.trim().replace(/\s+/g, " ");
    if (!trimmed) {
        dom.resultsStatus.textContent = "Type something to search for, or choose a category.";
        dom.searchInput.focus();
        return;
    }

    if (search.controller) search.controller.abort();
    const controller = new AbortController();
    search.controller = controller;
    const id = ++search.requestId;

    if (!append) {
        search.query = trimmed;
        search.media = dom.mediaSelect.value;
        search.page = 0;
        search.items = [];
        search.ids = new Set();
        search.totalHits = 0;
        search.hasMore = false;
        dom.galleryGrid.replaceChildren();
        dom.loadMore.hidden = true;
        dom.resultsStatus.textContent = `Searching NASA for “${trimmed}”…`;
        updateCategoryButtons();
    }

    const page = search.page + 1;
    dom.galleryEmpty.hidden = true;
    dom.galleryError.hidden = true;
    setSearchLoading(true, append);
    showSkeletons(append ? 4 : 8);

    try {
        const { data } = await fetchJson(buildSearchUrl(search.query, search.media, page), { signal: controller.signal });
        if (id !== search.requestId) return;

        const collection = data && data.collection;
        if (!collection || !Array.isArray(collection.items)) {
            throw new ApiError("NASA's image library returned data in an unexpected format.", { kind: "parse" });
        }

        const fresh = [];
        collection.items.forEach((raw) => {
            const item = normalizeLibraryItem(raw);
            if (!item || search.ids.has(item.id)) return; // skip unusable and duplicate results
            search.ids.add(item.id);
            fresh.push(item);
        });

        search.page = page;
        search.items.push(...fresh);
        const hits = Number(collection.metadata?.total_hits);
        search.totalHits = Number.isFinite(hits) ? hits : search.items.length;
        const hasNextLink = Array.isArray(collection.links) && collection.links.some((l) => l && l.rel === "next");
        search.hasMore = hasNextLink && page * LIBRARY_PAGE_SIZE < LIBRARY_MAX_RESULTS;

        removeSkeletons();
        const startIndex = search.items.length - fresh.length;
        const fragment = document.createDocumentFragment();
        fresh.forEach((item, i) => fragment.append(createCard(item, "gallery", startIndex + i)));
        dom.galleryGrid.append(fragment);

        if (!search.items.length) {
            dom.galleryEmptyText.textContent = `NASA's library has no ${mediaLabel(search.media)} matching “${search.query}”. Try a different word or a category above.`;
            dom.galleryEmpty.hidden = false;
            dom.resultsStatus.textContent = "";
        } else {
            renderResultsStatus();
        }
        dom.loadMore.hidden = !search.hasMore;
        if (!search.hasMore && search.items.length && page * LIBRARY_PAGE_SIZE >= LIBRARY_MAX_RESULTS) {
            dom.resultsStatus.append(" · NASA shows at most 10,000 results per search. Refine the search to see others.");
        }
    } catch (error) {
        if (id !== search.requestId || isAbort(error)) return;
        console.warn(error);
        removeSkeletons();
        search.lastAction = () => runSearch(search.query, { append });
        dom.galleryErrorText.textContent = error.message;
        dom.galleryError.hidden = false;
        if (append) {
            dom.loadMore.hidden = false;
        } else {
            dom.resultsStatus.textContent = "";
        }
    } finally {
        if (id === search.requestId) {
            setSearchLoading(false, append);
            search.controller = null;
        }
    }
}

function clearSearch() {
    if (search.controller) search.controller.abort();
    search.requestId += 1;
    search.query = "";
    search.items = [];
    search.ids = new Set();
    dom.searchInput.value = "";
    dom.galleryGrid.replaceChildren();
    dom.galleryEmpty.hidden = true;
    dom.galleryError.hidden = true;
    dom.loadMore.hidden = true;
    dom.resultsStatus.textContent = "Search cleared. Type a search or choose a category.";
    setSearchLoading(false, false);
    updateCategoryButtons();
    dom.searchInput.focus();
}

/* =========================================================
   Cards (shared by the gallery and favourites)
   ========================================================= */

function createCard(item, context, index) {
    const card = document.createElement("article");
    card.className = "card";
    card.style.animationDelay = `${Math.min(index % LIBRARY_PAGE_SIZE, 12) * 30}ms`;

    const open = document.createElement("button");
    open.type = "button";
    open.className = "card-open";
    open.dataset.context = context;
    open.dataset.index = String(index);
    open.setAttribute("aria-label", `View details: ${item.title}`);

    const thumb = document.createElement("div");
    thumb.className = "card-thumb";
    if (item.thumb) {
        const img = document.createElement("img");
        img.className = "is-loading";
        img.loading = "lazy";
        img.decoding = "async";
        img.width = 640;
        img.height = 480;
        img.alt = item.title;
        img.src = item.thumb;
        img.addEventListener("load", () => img.classList.remove("is-loading"));
        img.addEventListener("error", () => {
            img.remove();
            thumb.append(thumbMissing());
        });
        thumb.append(img);
    } else {
        thumb.append(thumbMissing());
    }
    const badge = document.createElement("span");
    badge.className = "card-badge";
    badge.textContent = item.source === "apod" ? "APOD" : item.mediaType;
    thumb.append(badge);

    const body = document.createElement("div");
    body.className = "card-body";
    const title = document.createElement("h3");
    title.className = "card-title";
    title.textContent = item.title;
    body.append(title);
    if (item.description) {
        const desc = document.createElement("p");
        desc.className = "card-desc";
        desc.textContent = item.description;
        body.append(desc);
    }
    const meta = document.createElement("p");
    meta.className = "card-meta";
    const date = document.createElement("span");
    date.textContent = formatDate(item.date);
    const nasaId = document.createElement("span");
    nasaId.textContent = item.source === "apod" ? item.nasaId : `ID ${item.nasaId}`;
    meta.append(date, nasaId);
    body.append(meta);

    open.append(thumb, body);

    const fav = document.createElement("button");
    fav.type = "button";
    fav.className = "card-fav";
    fav.dataset.favId = item.id;
    fav.append(heartIcon());
    syncFavouriteButton(fav, favourites.has(item.id), item.title);
    fav.addEventListener("click", () => toggleFavourite(item));

    const links = document.createElement("div");
    links.className = "card-links";
    const source = document.createElement("a");
    source.href = item.link;
    source.target = "_blank";
    source.rel = "noopener noreferrer";
    source.textContent = "View on NASA ↗";
    source.setAttribute("aria-label", `${item.title} on NASA's website (opens in a new tab)`);
    links.append(source);

    card.append(open, fav, links);
    return card;
}

function thumbMissing() {
    const span = document.createElement("span");
    span.className = "thumb-missing";
    span.textContent = "Preview unavailable";
    return span;
}

/* =========================================================
   Favourites (localStorage)
   ========================================================= */

const favourites = new Map(); // id → item, newest first

const FAV_SOURCES = new Set(["library", "apod"]);

/** Validate and clean one stored favourite; returns null if unusable. */
function sanitizeFavourite(value) {
    if (!value || typeof value !== "object") return null;
    const text = (v, max = 500) => (typeof v === "string" ? v.slice(0, max) : "");
    const id = text(value.id, 200).trim();
    const title = text(value.title, 300).trim();
    if (!id || !title || !FAV_SOURCES.has(value.source)) return null;

    return {
        id,
        source: value.source,
        nasaId: text(value.nasaId, 200) || id,
        title,
        description: text(value.description, 6000),
        date: text(value.date, 40) || null,
        mediaType: text(value.mediaType, 30) || "image",
        thumb: safeAssetUrl(value.thumb),
        large: safeAssetUrl(value.large),
        original: safeAssetUrl(value.original),
        link: safeUrl(value.link) || (value.source === "apod" ? "https://science.nasa.gov/apod/" : LIBRARY_DETAILS_URL + encodeURIComponent(id)),
        creator: text(value.creator, 600),
        center: text(value.center, 120),
        keywords: Array.isArray(value.keywords) ? value.keywords.filter((k) => typeof k === "string").slice(0, 12).map((k) => k.slice(0, 80)) : [],
        collection: safeAssetUrl(value.collection),
        savedAt: Number.isFinite(value.savedAt) ? value.savedAt : 0,
    };
}

function loadFavourites() {
    favourites.clear();
    let raw = null;
    try {
        raw = localStorage.getItem(FAVOURITES_KEY);
    } catch {
        showFavNotice("Your browser is blocking local storage, so favourites can't be saved in this session.");
        return;
    }
    if (!raw) return;

    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch {
        showFavNotice("Your saved favourites couldn't be read (the stored data was damaged), so the list starts empty.");
        return;
    }
    if (!Array.isArray(parsed)) {
        showFavNotice("Your saved favourites were in an unexpected format, so the list starts empty.");
        return;
    }

    let skipped = 0;
    parsed
        .map(sanitizeFavourite)
        .forEach((item) => {
            if (!item || favourites.has(item.id)) {
                skipped += 1;
                return;
            }
            favourites.set(item.id, item);
        });
    if (skipped) {
        showFavNotice(`${skipped} saved favourite${skipped === 1 ? "" : "s"} couldn't be read and ${skipped === 1 ? "was" : "were"} skipped.`);
    }
}

function saveFavourites() {
    try {
        localStorage.setItem(FAVOURITES_KEY, JSON.stringify([...favourites.values()]));
        return true;
    } catch {
        showToast("Couldn't save favourites — browser storage is full or blocked.");
        return false;
    }
}

function showFavNotice(message) {
    dom.favNotice.textContent = message;
    dom.favNotice.hidden = false;
}

function sortedFavourites() {
    return [...favourites.values()].sort((a, b) => b.savedAt - a.savedAt);
}

function toggleFavourite(item) {
    const wasSaved = favourites.has(item.id);
    if (wasSaved) {
        favourites.delete(item.id);
    } else {
        if (favourites.size >= MAX_FAVOURITES) {
            showToast(`You can save up to ${MAX_FAVOURITES} favourites. Remove some to add more.`);
            return;
        }
        const clean = sanitizeFavourite({ ...item, savedAt: Date.now() });
        if (!clean) {
            showToast("This item is missing information and can't be saved.");
            return;
        }
        favourites.set(clean.id, clean);
    }

    if (!saveFavourites()) {
        // Roll back so the UI matches what is actually stored.
        if (wasSaved) favourites.set(item.id, item);
        else favourites.delete(item.id);
        return;
    }
    showToast(wasSaved ? `Removed “${item.title}” from favourites` : `Saved “${item.title}” to favourites`);
    refreshFavouriteViews();
}

function syncFavouriteButton(button, saved, title) {
    button.setAttribute("aria-pressed", String(saved));
    const label = button.querySelector(".fav-label");
    if (label) {
        label.textContent = saved ? "Saved to favourites" : "Save to favourites";
    } else {
        const name = title || button.dataset.favTitle || "this picture";
        button.dataset.favTitle = name;
        button.setAttribute("aria-label", saved ? `Remove ${name} from favourites` : `Add ${name} to favourites`);
        button.title = saved ? "Remove from favourites" : "Add to favourites";
    }
}

function refreshFavouriteViews() {
    // Update every heart button on the page.
    document.querySelectorAll("[data-fav-id]").forEach((button) => {
        syncFavouriteButton(button, favourites.has(button.dataset.favId));
    });
    renderFavourites();
}

function renderFavourites() {
    const list = sortedFavourites();
    const count = list.length;
    dom.navFavCount.textContent = String(count);
    dom.statFavourites.textContent = String(count);
    dom.favEmpty.hidden = count > 0;
    dom.favClear.hidden = count === 0;

    const fragment = document.createDocumentFragment();
    list.forEach((item, i) => fragment.append(createCard(item, "favourites", i)));
    dom.favGrid.replaceChildren(fragment);

    // Keep the open dialog's list in step if it is showing favourites.
    if (detail.context === "favourites" && dom.detail.open) {
        const currentId = detail.list[detail.index]?.id;
        detail.list = list;
        const idx = list.findIndex((it) => it.id === currentId);
        if (idx >= 0) detail.index = idx;
        updateDetailNav();
    }
}

/* =========================================================
   Detail dialog
   ========================================================= */

const detail = {
    list: [],
    index: 0,
    context: null,
    opener: null,
    requestId: 0,
    videoCache: new Map(),
};

function openDetail(context, index, opener) {
    const list = context === "favourites" ? sortedFavourites() : search.items;
    if (!list[index]) return;
    detail.list = list;
    detail.index = index;
    detail.context = context;
    detail.opener = opener;
    renderDetail();
    if (!dom.detail.open) dom.detail.showModal();
    dom.detailClose.focus();
}

function closeDetail() {
    if (dom.detail.open) dom.detail.close();
}

function updateDetailNav() {
    const many = detail.list.length > 1;
    dom.detailNav.hidden = !many;
    dom.detailPrev.disabled = detail.index <= 0;
    dom.detailNext.disabled = detail.index >= detail.list.length - 1;
    dom.detailPosition.textContent = `${detail.index + 1} of ${detail.list.length}`;
}

function setFact(node, value) {
    node.textContent = value && String(value).trim() ? value : "Not provided";
}

function renderDetail() {
    const item = detail.list[detail.index];
    if (!item) return;
    const requestId = ++detail.requestId;

    updateDetailNav();
    dom.detailType.textContent = item.source === "apod" ? `APOD · ${item.mediaType}` : item.mediaType;
    dom.detailTitle.textContent = item.title;
    setFact(dom.detailDate, item.date ? formatDate(item.date, "long") : "");
    setFact(dom.detailCreator, item.creator);
    setFact(dom.detailCenter, item.center);
    setFact(dom.detailId, item.nasaId);
    dom.detailDescription.textContent = item.description || "NASA hasn't provided a description for this item.";
    dom.detailKeywords.textContent = item.keywords.length ? `Keywords: ${item.keywords.join(", ")}` : "";

    dom.detailSource.href = item.link;
    dom.detailSource.textContent = item.source === "apod" ? "View on NASA APOD" : "View on NASA Images";
    if (item.original) {
        dom.detailOriginal.href = item.original;
        dom.detailOriginal.hidden = false;
    } else {
        dom.detailOriginal.hidden = true;
    }

    dom.detailFav.dataset.favId = item.id;
    syncFavouriteButton(dom.detailFav, favourites.has(item.id));

    renderDetailMedia(item, requestId);
}

function detailImage(item) {
    const img = document.createElement("img");
    img.alt = item.title;
    img.decoding = "async";
    img.src = item.large || item.thumb;
    img.addEventListener("error", () => {
        if (item.thumb && img.src !== item.thumb) img.src = item.thumb;
        else dom.detailMedia.replaceChildren(missingMedia("The image file couldn't be loaded."));
    });
    return img;
}

async function renderDetailMedia(item, requestId) {
    dom.detailMedia.replaceChildren();

    if (item.mediaType !== "video" || item.source !== "library") {
        if (item.large || item.thumb) {
            dom.detailMedia.append(detailImage(item));
            if (item.source === "apod" && item.mediaType !== "image") {
                const note = document.createElement("p");
                note.className = "sr-only";
                note.textContent = "Still frame. Use View on NASA APOD to watch.";
                dom.detailMedia.append(note);
            }
        } else {
            dom.detailMedia.append(missingMedia("NASA didn't provide a preview for this item."));
        }
        return;
    }

    // Library video: the playable files are listed in the item's collection.json
    const loading = document.createElement("div");
    loading.className = "media-loading";
    const spinner = document.createElement("span");
    spinner.className = "spinner";
    const text = document.createElement("span");
    text.textContent = "Loading video…";
    loading.append(spinner, text);
    dom.detailMedia.append(loading);

    try {
        const files = await getVideoFiles(item);
        if (requestId !== detail.requestId) return;
        const pick = (suffix) => files.find((f) => f.toLowerCase().includes(suffix));
        const src = pick("~mobile.mp4") || pick("~small.mp4") || pick("~medium.mp4") || pick("~preview.mp4") || pick("~large.mp4") || pick("~orig.mp4") || files.find((f) => /\.mp4$/i.test(f));
        if (!src) throw new ApiError("No playable video file was listed.");

        const video = document.createElement("video");
        video.controls = true;
        video.preload = "metadata";
        video.playsInline = true;
        if (item.thumb) video.poster = item.thumb;
        video.setAttribute("aria-label", item.title);
        const source = document.createElement("source");
        source.src = src;
        source.type = "video/mp4";
        video.append(source);
        const captions = files.find((f) => /\.vtt$/i.test(f));
        if (captions) {
            const track = document.createElement("track");
            track.kind = "captions";
            track.label = "English";
            track.srclang = "en";
            track.src = captions;
            video.append(track);
        }
        video.addEventListener("error", () => {
            dom.detailMedia.replaceChildren(missingMedia("This video couldn't be played here. Use “View on NASA Images” to watch it.", item.thumb));
        }, true);
        dom.detailMedia.replaceChildren(video);
    } catch (error) {
        if (requestId !== detail.requestId) return;
        console.warn("Video unavailable:", error);
        dom.detailMedia.replaceChildren(missingMedia("The video couldn't be loaded here. Use “View on NASA Images” to watch it.", item.thumb));
    }
}

async function getVideoFiles(item) {
    if (detail.videoCache.has(item.id)) return detail.videoCache.get(item.id);
    if (!item.collection) throw new ApiError("This video has no asset list.");
    const { data } = await fetchJson(item.collection);
    if (!Array.isArray(data)) throw new ApiError("The video asset list was in an unexpected format.");
    const files = data.map((href) => safeAssetUrl(href)).filter(Boolean);
    detail.videoCache.set(item.id, files);
    return files;
}

function stepDetail(direction) {
    const next = detail.index + direction;
    if (next < 0 || next >= detail.list.length) return;
    detail.index = next;
    renderDetail();
}

/* =========================================================
   Navigation
   ========================================================= */

function setNavOpen(open) {
    dom.nav.classList.toggle("is-open", open);
    dom.navToggle.setAttribute("aria-expanded", String(open));
}

function setActiveSection(id) {
    dom.navLinks.forEach((link) => {
        const active = link.dataset.section === id;
        link.classList.toggle("is-active", active);
        if (active) link.setAttribute("aria-current", "location");
        else link.removeAttribute("aria-current");
    });
}

function initSectionObserver() {
    const sections = ["home", "apod", "gallery", "favourites"].map((id) => $(id)).filter(Boolean);
    const visible = new Map();
    const observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => visible.set(entry.target.id, entry.isIntersecting ? entry.intersectionRatio : 0));
        // Near the bottom of the page the last section wins.
        if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) {
            setActiveSection("favourites");
            return;
        }
        let best = null;
        let bestRatio = 0;
        sections.forEach((section) => {
            const ratio = visible.get(section.id) || 0;
            if (ratio > bestRatio) {
                best = section.id;
                bestRatio = ratio;
            }
        });
        if (best) setActiveSection(best);
    }, { rootMargin: "-35% 0px -55% 0px", threshold: [0, 0.01, 0.5, 1] });
    sections.forEach((section) => observer.observe(section));
    setActiveSection("home");
}

/* =========================================================
   Event wiring
   ========================================================= */

function renderCategories() {
    const fragment = document.createDocumentFragment();
    CATEGORIES.forEach((category) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "category";
        button.textContent = category.label;
        button.dataset.query = category.query;
        button.setAttribute("aria-pressed", "false");
        button.title = `Search NASA for “${category.query}”`;
        fragment.append(button);
    });
    dom.categories.append(fragment);
}

function bindEvents() {
    // Navigation
    dom.navToggle.addEventListener("click", () => setNavOpen(!dom.nav.classList.contains("is-open")));
    dom.navLinks.forEach((link) => link.addEventListener("click", () => setNavOpen(false)));
    document.addEventListener("click", (event) => {
        if (dom.nav.classList.contains("is-open") && !dom.nav.contains(event.target) && !dom.navToggle.contains(event.target)) {
            setNavOpen(false);
        }
    });
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && dom.nav.classList.contains("is-open")) {
            setNavOpen(false);
            dom.navToggle.focus();
        }
    });

    // APOD
    dom.apodPrev.addEventListener("click", () => stepApod(-1));
    dom.apodNext.addEventListener("click", () => stepApod(1));
    dom.apodLatest.addEventListener("click", () => {
        if (apod.latest) goToApodDate(apod.latest.date);
        else loadLatestApod();
    });
    dom.apodDate.addEventListener("change", () => {
        if (dom.apodDate.value && dom.apodDate.value !== apod.current?.date) goToApodDate(dom.apodDate.value);
    });
    dom.apodRetry.addEventListener("click", () => (apod.lastAction || loadLatestApod)());
    dom.apodMore.addEventListener("click", () => {
        const expanded = dom.apodExplanation.classList.toggle("is-expanded");
        dom.apodMore.setAttribute("aria-expanded", String(expanded));
        dom.apodMore.textContent = expanded ? "Show less" : "Read full explanation";
    });
    dom.apodFav.addEventListener("click", () => {
        if (apod.current) toggleFavourite(apodToItem(apod.current));
    });

    // Gallery
    dom.searchForm.addEventListener("submit", (event) => {
        event.preventDefault();
        runSearch(dom.searchInput.value);
    });
    dom.clearButton.addEventListener("click", clearSearch);
    dom.mediaSelect.addEventListener("change", () => {
        if (search.query) runSearch(search.query);
    });
    dom.categories.addEventListener("click", (event) => {
        const button = event.target.closest(".category");
        if (!button) return;
        dom.searchInput.value = button.dataset.query;
        runSearch(button.dataset.query);
    });
    dom.loadMore.addEventListener("click", () => {
        if (!search.loading && search.hasMore) runSearch(search.query, { append: true });
    });
    dom.galleryRetry.addEventListener("click", () => {
        if (search.lastAction) search.lastAction();
    });

    // Opening cards (gallery and favourites share one handler each)
    [dom.galleryGrid, dom.favGrid].forEach((grid) => {
        grid.addEventListener("click", (event) => {
            const open = event.target.closest(".card-open");
            if (open) openDetail(open.dataset.context, Number(open.dataset.index), open);
        });
    });

    // Favourites
    dom.favClear.addEventListener("click", () => {
        if (!favourites.size) return;
        if (!window.confirm(`Remove all ${favourites.size} favourites?`)) return;
        const backup = new Map(favourites);
        favourites.clear();
        if (!saveFavourites()) {
            backup.forEach((v, k) => favourites.set(k, v));
            return;
        }
        refreshFavouriteViews();
        showToast("All favourites removed");
    });
    window.addEventListener("storage", (event) => {
        if (event.key === FAVOURITES_KEY) {
            loadFavourites();
            refreshFavouriteViews();
        }
    });

    // Detail dialog
    dom.detailClose.addEventListener("click", closeDetail);
    dom.detailPrev.addEventListener("click", () => stepDetail(-1));
    dom.detailNext.addEventListener("click", () => stepDetail(1));
    dom.detailFav.addEventListener("click", () => {
        const item = detail.list[detail.index];
        if (item) toggleFavourite(item);
    });
    dom.detail.addEventListener("click", (event) => {
        if (event.target === dom.detail) closeDetail(); // click on the backdrop
    });
    dom.detail.addEventListener("keydown", (event) => {
        const tag = event.target.tagName;
        if (tag === "VIDEO" || tag === "INPUT") return;
        if (event.key === "ArrowLeft") stepDetail(-1);
        if (event.key === "ArrowRight") stepDetail(1);
    });
    dom.detail.addEventListener("close", () => {
        detail.requestId += 1;
        dom.detailMedia.replaceChildren(); // stops any playing video
        const opener = detail.opener;
        if (opener && opener.isConnected) opener.focus();
        else {
            // The card may have been removed (e.g. un-favourited): focus its section instead.
            const fallback = detail.context === "favourites" ? $("favourites-title") : dom.searchInput;
            if (fallback) {
                fallback.setAttribute("tabindex", "-1");
                fallback.focus();
            }
        }
    });
}

/* =========================================================
   Start
   ========================================================= */

function init() {
    renderCategories();
    loadFavourites();
    renderFavourites();
    bindEvents();
    initSectionObserver();

    loadLatestApod();
    dom.searchInput.value = CATEGORIES[0].query;
    runSearch(CATEGORIES[0].query);
}

init();
