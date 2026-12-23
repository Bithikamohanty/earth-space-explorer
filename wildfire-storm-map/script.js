/* =========================================================
   Wildfire & Storm Map — Earth & Space Explorer
   Data:  NASA EONET API v3  https://eonet.gsfc.nasa.gov/docs/v3
   Map:   Leaflet 1.9.4 + OpenStreetMap tiles
   ========================================================= */

"use strict";

/* ---------- Configuration ---------- */

const EONET_BASE = "https://eonet.gsfc.nasa.gov/api/v3";
const REQUEST_TIMEOUT_MS = 60000;   // EONET is slow: "all open events" is ~5 MB
const MAX_LIST_ITEMS = 200;         // event list cap (thousands of wildfires are open)
const SEARCH_DEBOUNCE_MS = 250;

/**
 * Categories this dashboard supports, keyed by the real EONET category ID
 * (as returned by GET /categories — e.g. "severeStorms", not "Severe Storms").
 * Titles shown in the UI come from the API; `label` is only a fallback.
 * Each category has a colour (CSS variable) AND a marker shape, because
 * eight colours on a map can't be told apart by colour alone.
 */
const SUPPORTED_CATEGORIES = [
    { id: "wildfires", label: "Wildfires", shape: "circle" },
    { id: "severeStorms", label: "Severe Storms", shape: "diamond" },
    { id: "volcanoes", label: "Volcanoes", shape: "triangle" },
    { id: "floods", label: "Floods", shape: "square" },
    { id: "seaLakeIce", label: "Sea and Lake Ice", shape: "hexagon" },
    { id: "drought", label: "Drought", shape: "triangleDown" },
    { id: "landslides", label: "Landslides", shape: "pentagon" },
    { id: "dustHaze", label: "Dust and Haze", shape: "star" },
];

/* ---------- DOM references ---------- */

const $ = (id) => document.getElementById(id);

const el = {
    navToggle: $("nav-toggle"),
    mainNav: $("main-nav"),
    dataStatus: $("data-status"),
    dataStatusText: $("data-status-text"),
    lastUpdated: $("last-updated"),
    refreshButton: $("refresh-button"),

    statTotal: $("stat-total"),
    statTotalNote: $("stat-total-note"),
    statWildfires: $("stat-wildfires"),
    statStorms: $("stat-storms"),
    statVolcanoes: $("stat-volcanoes"),
    statTotalSub: $("stat-total-sub"),
    statWildfiresSub: $("stat-wildfires-sub"),
    statStormsSub: $("stat-storms-sub"),
    statVolcanoesSub: $("stat-volcanoes-sub"),

    searchInput: $("search-input"),
    statusSelect: $("status-select"),
    periodSelect: $("period-select"),
    periodHint: $("period-hint"),
    categoryList: $("category-list"),
    clearFilters: $("clear-filters"),

    eventList: $("event-list"),
    listCount: $("list-count"),
    listNote: $("list-note"),

    map: $("map"),
    mapLoading: $("map-loading"),
    mapError: $("map-error"),
    mapErrorText: $("map-error-text"),
    retryButton: $("retry-button"),
    mapEmpty: $("map-empty"),
    mapLegendList: $("map-legend-list"),
    mapNote: $("map-note"),

    detailsPanel: $("details-panel"),
    detailsClose: $("details-close"),
    detailsEmpty: $("details-empty"),
    detailsContent: $("details-content"),
    detailHero: $("detail-hero"),
    detailRelative: $("detail-relative"),
    detailZoom: $("detail-zoom"),
    detailCopy: $("detail-copy"),
    detailCategory: $("detail-category"),
    detailTitle: $("detail-title"),
    detailStatus: $("detail-status"),
    detailDate: $("detail-date"),
    detailCoords: $("detail-coords"),
    detailMagnitude: $("detail-magnitude"),
    detailPoints: $("detail-points"),
    detailId: $("detail-id"),
    detailDescription: $("detail-description"),
    detailSources: $("detail-sources"),
    detailEonetLink: $("detail-eonet-link"),
};

/* ---------- Application state ---------- */

const state = {
    categories: [],          // supported categories present in the API: { id, title, shape, color }
    categoryById: new Map(),
    events: [],              // normalized events from the last successful load
    eventById: new Map(),
    selectedId: null,
    requestId: 0,            // ignores responses from superseded requests
    responseCache: new Map(),// in-memory cache: URL -> raw JSON (Refresh bypasses it)
};

/* ---------- Formatting helpers ---------- */

const fmtInt = new Intl.NumberFormat("en-US");
const fmtDateTime = new Intl.DateTimeFormat("en-US", {
    year: "numeric", month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC",
});
const fmtDate = new Intl.DateTimeFormat("en-US", {
    year: "numeric", month: "short", day: "numeric", timeZone: "UTC",
});
const fmtClock = new Intl.DateTimeFormat("en-US", {
    year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});

/** "Dec 22, 2026, 06:00 UTC", or "Unknown date" for missing values. */
function formatDateTime(date) {
    return date ? `${fmtDateTime.format(date)} UTC` : "Unknown date";
}

const fmtRelative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "3 days ago", "in 2 hours", "last month"… for a Date (null-safe). */
function formatRelative(date) {
    if (!date) return "Unknown time";
    const seconds = (date.getTime() - Date.now()) / 1000;
    const units = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]];
    for (const [unit, size] of units) {
        if (Math.abs(seconds) >= size) return fmtRelative.format(Math.round(seconds / size), unit);
    }
    return "just now";
}

/** "12.345° N, 98.765° W" */
function formatCoords(lat, lng) {
    const ns = lat >= 0 ? "N" : "S";
    const ew = lng >= 0 ? "E" : "W";
    return `${Math.abs(lat).toFixed(3)}° ${ns}, ${Math.abs(lng).toFixed(3)}° ${ew}`;
}

/** Formats an EONET magnitude such as 939 "acres" or 35 "kts". */
function formatMagnitude(point) {
    if (!point || point.magnitudeValue === null) return "Not reported";
    const unit = point.magnitudeUnit ? ` ${point.magnitudeUnit}` : "";
    return `${fmtInt.format(point.magnitudeValue)}${unit}`;
}

/**
 * Returns a safe absolute http(s) URL, or null. Stops javascript: and
 * other unexpected schemes from ever reaching an href.
 */
function safeUrl(value) {
    try {
        const url = new URL(String(value));
        return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
    } catch {
        return null;
    }
}

/** Creates an element with optional class and text (text is always textContent). */
function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
}

/** Returns a debounced version of fn. */
function debounce(fn, delay) {
    let timer;
    return (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), delay);
    };
}

/* ---------- API access ---------- */

/**
 * Fetches JSON with a timeout. Throws an Error with a user-friendly
 * message for network failures, timeouts, HTTP errors and bad JSON.
 */
async function fetchJson(url, { useCache = true } = {}) {
    if (useCache && state.responseCache.has(url)) {
        return state.responseCache.get(url);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    let response;
    try {
        response = await fetch(url, { signal: controller.signal, headers: { Accept: "application/json" } });
    } catch (error) {
        if (error.name === "AbortError") {
            throw new Error("NASA EONET took too long to respond. Please try again in a moment.");
        }
        throw new Error("Could not reach NASA EONET. Check your internet connection and try again.");
    } finally {
        clearTimeout(timer);
    }

    if (!response.ok) {
        if (response.status === 429) {
            throw new Error("NASA EONET is rate-limiting requests. Please wait a minute and refresh.");
        }
        if (response.status >= 500) {
            throw new Error(`NASA EONET is temporarily unavailable (error ${response.status}). Please try again later.`);
        }
        throw new Error(`NASA EONET returned an error (${response.status}).`);
    }

    let data;
    try {
        data = await response.json();
    } catch {
        throw new Error("NASA EONET returned data in an unexpected format.");
    }

    state.responseCache.set(url, data);
    return data;
}

/**
 * Loads the category list from EONET and keeps only the supported
 * categories that the API actually returns, so filtering always uses
 * real category IDs. Falls back to the built-in list if the call fails.
 */
async function loadCategories() {
    let apiCategories = null;
    try {
        const data = await fetchJson(`${EONET_BASE}/categories`);
        if (Array.isArray(data.categories)) apiCategories = data.categories;
    } catch (error) {
        console.warn("EONET categories unavailable, using built-in list:", error);
    }

    const styles = getComputedStyle(document.documentElement);
    const titles = new Map((apiCategories ?? []).map((c) => [String(c.id), String(c.title ?? c.id)]));

    state.categories = SUPPORTED_CATEGORIES
        .filter((c) => !apiCategories || titles.has(c.id))
        .map((c) => ({
            ...c,
            title: titles.get(c.id) ?? c.label,
            color: styles.getPropertyValue(`--cat-${c.id}`).trim() || "#9aa8bf",
        }));
    state.categoryById = new Map(state.categories.map((c) => [c.id, c]));

    renderCategoryFilters();
    renderLegend();
    renderStatIcons();
}

/** Puts each category's marker shape into its statistics card icon. */
function renderStatIcons() {
    document.querySelectorAll(".stat-icon[data-category]").forEach((slot) => {
        const category = state.categoryById.get(slot.dataset.category);
        if (category) {
            slot.replaceChildren(createShapeIcon(category, 18));
        } else if (slot.dataset.category === "total") {
            slot.replaceChildren(createTotalIcon());
        }
    });
}

/** Stacked-layers icon for the "total" card. */
function createTotalIcon() {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linejoin", "round");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", "M12 3 3 8l9 5 9-5-9-5ZM3 13l9 5 9-5M3 17.5l9 5 9-5");
    svg.appendChild(path);
    return svg;
}

/** Builds the /events URL from the status and date-range selects. */
function buildEventsUrl() {
    const params = new URLSearchParams({ status: el.statusSelect.value });
    if (el.periodSelect.value) params.set("days", el.periodSelect.value);
    params.set("category", state.categories.map((c) => c.id).join(","));
    return `${EONET_BASE}/events?${params}`;
}

/* ---------- Data normalization ---------- */

/** True for a finite latitude/longitude pair inside valid ranges. */
function isValidLatLng(lat, lng) {
    return Number.isFinite(lat) && Number.isFinite(lng) &&
        lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

/**
 * Converts one EONET geometry entry into { lat, lng, date, magnitude… }.
 * GeoJSON order is [longitude, latitude]. Polygons are reduced to the
 * average of their outer ring. Returns null for missing/invalid coordinates.
 */
function normalizeGeometry(geometry) {
    if (!geometry || !Array.isArray(geometry.coordinates)) return null;

    let lng;
    let lat;
    if (geometry.type === "Point") {
        [lng, lat] = geometry.coordinates.map(Number);
    } else if (geometry.type === "Polygon" && Array.isArray(geometry.coordinates[0])) {
        const ring = geometry.coordinates[0].filter((p) => Array.isArray(p) && p.length >= 2);
        if (!ring.length) return null;
        lng = ring.reduce((sum, p) => sum + Number(p[0]), 0) / ring.length;
        lat = ring.reduce((sum, p) => sum + Number(p[1]), 0) / ring.length;
    } else {
        return null;
    }

    if (!isValidLatLng(lat, lng)) return null;

    const date = geometry.date ? new Date(geometry.date) : null;
    const magnitude = Number.parseFloat(geometry.magnitudeValue);

    return {
        lat,
        lng,
        date: date && !Number.isNaN(date.getTime()) ? date : null,
        magnitudeValue: Number.isFinite(magnitude) ? magnitude : null,
        magnitudeUnit: geometry.magnitudeUnit ? String(geometry.magnitudeUnit) : "",
    };
}

/**
 * Converts a raw EONET event into a plain object used by the whole app.
 * Only categories this dashboard supports are kept; events with none are dropped.
 */
function normalizeEvent(raw) {
    const categories = (Array.isArray(raw.categories) ? raw.categories : [])
        .map((c) => state.categoryById.get(String(c.id)))
        .filter(Boolean);
    if (!categories.length) return null;

    const points = (Array.isArray(raw.geometry) ? raw.geometry : [])
        .map(normalizeGeometry)
        .filter(Boolean)
        .sort((a, b) => (a.date?.getTime() ?? 0) - (b.date?.getTime() ?? 0));

    const latest = points.length ? points[points.length - 1] : null;
    const latestRawDate = (Array.isArray(raw.geometry) ? raw.geometry : [])
        .map((g) => new Date(g?.date))
        .filter((d) => !Number.isNaN(d.getTime()))
        .sort((a, b) => b - a)[0] ?? null;

    const closedDate = raw.closed ? new Date(raw.closed) : null;

    return {
        id: String(raw.id ?? ""),
        title: String(raw.title ?? "Untitled event").trim(),
        description: raw.description ? String(raw.description) : "",
        link: safeUrl(raw.link),
        isOpen: !raw.closed,
        closedDate: closedDate && !Number.isNaN(closedDate.getTime()) ? closedDate : null,
        categories,
        category: categories[0],
        sources: (Array.isArray(raw.sources) ? raw.sources : [])
            .map((s) => ({ id: String(s?.id ?? "Source"), url: safeUrl(s?.url) }))
            .filter((s) => s.url),
        points,
        latest,
        latestDate: latest?.date ?? latestRawDate,
        searchText: String(raw.title ?? "").toLowerCase(),
    };
}

/* ---------- Map setup ---------- */

let map;
let markerLayer;
let highlightLayer;
let pulseLayer;      // animated halos for open, less common events
let canvasRenderer;  // created in initMap() once Leaflet is confirmed loaded
let ShapeMarker;

/**
 * Draws a category shape (centred on p, roughly `r` in radius) on a canvas
 * context. The same geometry is used for the SVG icons in the legend & list.
 */
function shapePoints(shape, cx, cy, r) {
    const polygon = (sides, rotation, scale = 1.25) =>
        Array.from({ length: sides }, (_, i) => {
            const angle = rotation + (i * 2 * Math.PI) / sides;
            return [cx + Math.cos(angle) * r * scale, cy + Math.sin(angle) * r * scale];
        });

    switch (shape) {
        case "square": {
            const h = r * 0.95;
            return [[cx - h, cy - h], [cx + h, cy - h], [cx + h, cy + h], [cx - h, cy + h]];
        }
        case "diamond": return polygon(4, -Math.PI / 2, 1.35);
        case "triangle": return polygon(3, -Math.PI / 2, 1.45);
        case "triangleDown": return polygon(3, Math.PI / 2, 1.45);
        case "hexagon": return polygon(6, 0, 1.15);
        case "pentagon": return polygon(5, -Math.PI / 2, 1.2);
        case "star": {
            return Array.from({ length: 10 }, (_, i) => {
                const angle = -Math.PI / 2 + (i * Math.PI) / 5;
                const radius = i % 2 === 0 ? r * 1.5 : r * 0.65;
                return [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius];
            });
        }
        default: return null; // circle
    }
}

/**
 * A Leaflet CircleMarker drawn as a custom shape on the canvas renderer.
 * Keeps canvas performance (7,000+ markers) without an extra plugin.
 * Overrides Leaflet 1.9's internal _updatePath, so the version is pinned in index.html.
 */
function defineShapeMarker() {
    return L.CircleMarker.extend({
    options: { shape: "circle" },

    _updatePath() {
        const renderer = this._renderer;
        if (!renderer._drawing || this._empty()) return;

        const ctx = renderer._ctx;
        const p = this._point;
        const r = Math.max(Math.round(this._radius), 1);
        const points = shapePoints(this.options.shape, p.x, p.y, r);

        ctx.beginPath();
        if (points) {
            points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
            ctx.closePath();
        } else {
            ctx.arc(p.x, p.y, r, 0, Math.PI * 2, false);
        }
        renderer._fillStroke(ctx, this);
    },
    });
}

/** Builds a small SVG icon of a category's marker shape (for legend/list/popup). */
function createShapeIcon(category, size = 14) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "shape-icon");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 20 20");
    svg.setAttribute("aria-hidden", "true");

    const points = shapePoints(category.shape, 10, 10, 6);
    const shape = document.createElementNS(ns, points ? "polygon" : "circle");
    if (points) {
        shape.setAttribute("points", points.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" "));
    } else {
        shape.setAttribute("cx", "10");
        shape.setAttribute("cy", "10");
        shape.setAttribute("r", "6.5");
    }
    shape.setAttribute("fill", category.color);
    shape.setAttribute("stroke", "#0b1220");
    shape.setAttribute("stroke-width", "1");
    svg.appendChild(shape);
    return svg;
}

/** Creates the Leaflet map with OpenStreetMap tiles and attribution. */
function initMap() {
    canvasRenderer = L.canvas({ padding: 0.5 });
    ShapeMarker = defineShapeMarker();

    map = L.map(el.map, {
        center: WORLD_VIEW.center,
        zoom: WORLD_VIEW.zoom,
        minZoom: 2,
        maxZoom: 18,
        worldCopyJump: true,
        preferCanvas: true,
        maxBounds: [[-90, -540], [90, 540]],
    });

    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors | Events: <a href="https://eonet.gsfc.nasa.gov/">NASA EONET</a>',
    }).addTo(map);

    L.control.scale({ imperial: false }).addTo(map);

    markerLayer = L.layerGroup().addTo(map);
    pulseLayer = L.layerGroup().addTo(map);
    highlightLayer = L.layerGroup().addTo(map);

    addResetControl();
}

const WORLD_VIEW = { center: [20, 0], zoom: 2 };

/** A small Leaflet control (under the zoom buttons) that resets to the world view. */
function addResetControl() {
    const ResetControl = L.Control.extend({
        options: { position: "topleft" },
        onAdd() {
            const bar = L.DomUtil.create("div", "leaflet-bar");
            const button = L.DomUtil.create("a", "map-reset", bar);
            button.href = "#";
            button.title = "Reset to world view";
            button.setAttribute("role", "button");
            button.setAttribute("aria-label", "Reset map to world view");

            const ns = "http://www.w3.org/2000/svg";
            const svg = document.createElementNS(ns, "svg");
            svg.setAttribute("viewBox", "0 0 24 24");
            svg.setAttribute("width", "16");
            svg.setAttribute("height", "16");
            svg.setAttribute("fill", "none");
            svg.setAttribute("stroke", "currentColor");
            svg.setAttribute("stroke-width", "2");
            svg.setAttribute("aria-hidden", "true");
            const path = document.createElementNS(ns, "path");
            path.setAttribute("d", "M12 3a9 9 0 1 0 9 9M12 3c2.5 2.6 3.8 5.6 3.8 9M12 3c-2.5 2.6-3.8 5.6-3.8 9s1.3 6.4 3.8 9M3 12h18");
            svg.appendChild(path);
            button.appendChild(svg);

            L.DomEvent.disableClickPropagation(bar);
            L.DomEvent.on(button, "click", (e) => {
                L.DomEvent.preventDefault(e);
                map.closePopup();
                map.setView(WORLD_VIEW.center, WORLD_VIEW.zoom);
            });
            return bar;
        },
    });
    new ResetControl().addTo(map);
}

/* ---------- Filtering ---------- */

/** Category IDs whose checkboxes are ticked. */
function getCheckedCategoryIds() {
    return new Set(
        [...el.categoryList.querySelectorAll('input[type="checkbox"]:checked')].map((input) => input.value),
    );
}

/**
 * Applies the client-side filters (category checkboxes + name search)
 * to the loaded events. Status/date filters are applied by the API request.
 */
function getFilteredEvents() {
    const checked = getCheckedCategoryIds();
    const query = el.searchInput.value.trim().toLowerCase();

    return state.events.filter((event) =>
        event.categories.some((c) => checked.has(c.id)) &&
        (!query || event.searchText.includes(query)));
}

/* ---------- Rendering: markers ---------- */

/**
 * Groups events by (rounded) location so events that share coordinates
 * become one marker with a list popup instead of hidden overlapping markers.
 */
function groupByLocation(events) {
    const groups = new Map();
    for (const event of events) {
        if (!event.latest) continue;
        const key = `${event.latest.lat.toFixed(4)},${event.latest.lng.toFixed(4)}`;
        if (!groups.has(key)) groups.set(key, { lat: event.latest.lat, lng: event.latest.lng, events: [] });
        groups.get(key).events.push(event);
    }
    return [...groups.values()];
}

/** Draw order: the most common category (wildfires) first so rarer events sit on top. */
function categoryDrawRank(category) {
    return category.id === "wildfires" ? 0 : 1;
}

/** Rebuilds all map markers from the currently filtered events. */
function renderMarkers(events) {
    markerLayer.clearLayers();

    const groups = groupByLocation(events);
    groups.sort((a, b) => categoryDrawRank(a.events[0].category) - categoryDrawRank(b.events[0].category));

    for (const group of groups) {
        const lead = group.events[0];
        const isGroup = group.events.length > 1;

        const marker = new ShapeMarker([group.lat, group.lng], {
            renderer: canvasRenderer,
            shape: lead.category.shape,
            radius: lead.category.id === "wildfires" ? 5 : 7,
            fillColor: lead.category.color,
            fillOpacity: 0.95,
            color: isGroup ? "#ffffff" : "#0b1220",
            weight: isGroup ? 2 : 1,
        });

        marker.bindTooltip(
            isGroup ? `${group.events.length} events at this location` : lead.title,
            { direction: "top", offset: [0, -6] },
        );
        // Popup content is built lazily (as DOM, not HTML strings) when opened.
        marker.bindPopup(() => (isGroup ? buildGroupPopup(group) : buildEventPopup(lead)), {
            maxWidth: 300,
            autoPanPadding: [30, 30],
        });
        marker.on("click", () => {
            if (!isGroup) selectEvent(lead.id, { source: "map" });
        });

        marker.addTo(markerLayer);
    }

    renderPulses(events);

    const withoutLocation = events.filter((e) => !e.latest).length;
    el.mapNote.hidden = withoutLocation === 0;
    el.mapNote.textContent = withoutLocation
        ? `${fmtInt.format(withoutLocation)} event${withoutLocation === 1 ? "" : "s"} without valid coordinates ${withoutLocation === 1 ? "is" : "are"} listed but not mapped.`
        : "";

    el.mapEmpty.hidden = events.length > 0 || state.events.length === 0;
}

const MAX_PULSES = 150;

/**
 * Adds a softly pulsing halo around open events in the less common
 * categories (storms, volcanoes, floods…) so they stand out among
 * thousands of wildfire dots. Purely decorative: not interactive.
 */
function renderPulses(events) {
    pulseLayer.clearLayers();

    const candidates = events
        .filter((e) => e.isOpen && e.latest && e.category.id !== "wildfires")
        .slice(0, MAX_PULSES);

    for (const event of candidates) {
        const ring = document.createElement("span");
        ring.style.setProperty("--pulse-color", event.category.color);
        L.marker([event.latest.lat, event.latest.lng], {
            icon: L.divIcon({ className: "pulse-icon", html: ring, iconSize: [34, 34] }),
            interactive: false,
            keyboard: false,
        }).addTo(pulseLayer);
    }
}

/** Popup for a single event: category, name, date, sources and a details button. */
function buildEventPopup(event) {
    const root = make("div", "popup");

    const category = make("span", "popup-category");
    category.append(createShapeIcon(event.category, 12), event.categories.map((c) => c.title).join(", "));

    const title = make("h3", "popup-title", event.title);
    const meta = make("p", "popup-meta",
        `${event.isOpen ? "Open" : "Closed"} · ${formatDateTime(event.latestDate)}`);

    root.append(category, title, meta);

    if (event.sources.length) {
        const links = make("div", "popup-links");
        for (const source of event.sources) {
            const a = make("a", null, `${source.id} ↗`);
            a.href = source.url;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            links.appendChild(a);
        }
        root.appendChild(links);
    }

    const button = make("button", "button button-ghost popup-details-btn", "Show full details");
    button.type = "button";
    button.addEventListener("click", () => {
        selectEvent(event.id, { source: "popup" });
        revealDetailsOnSmallScreens();
    });
    root.appendChild(button);

    return root;
}

/** Popup for several events sharing one location: a list to pick from. */
function buildGroupPopup(group) {
    const root = make("div", "popup");
    root.appendChild(make("p", "popup-group-title",
        `${group.events.length} events at ${formatCoords(group.lat, group.lng)}`));

    const list = make("ul", "popup-group-list");
    for (const event of group.events) {
        const item = make("li");
        const button = make("button");
        button.type = "button";
        button.append(createShapeIcon(event.category, 12), event.title);
        button.addEventListener("click", () => {
            selectEvent(event.id, { source: "popup" });
            revealDetailsOnSmallScreens();
        });
        item.appendChild(button);
        list.appendChild(item);
    }
    root.appendChild(list);
    return root;
}

/* ---------- Rendering: sidebar ---------- */

/** Builds the category checkboxes (all ticked by default) with event counts. */
function renderCategoryFilters() {
    const fragment = document.createDocumentFragment();

    for (const category of state.categories) {
        const label = make("label", "category-option");
        label.dataset.category = category.id;
        label.style.setProperty("--opt-color", category.color);

        const input = make("input");
        input.type = "checkbox";
        input.value = category.id;
        input.checked = true;
        input.addEventListener("change", applyClientFilters);

        const count = make("span", "cat-count", "–");
        count.dataset.countFor = category.id;

        label.append(input, createShapeIcon(category), make("span", "cat-name", category.title), count);
        fragment.appendChild(label);
    }

    el.categoryList.replaceChildren(fragment);
}

/** Updates the per-category counts next to each checkbox. */
function updateCategoryCounts() {
    const counts = new Map();
    for (const event of state.events) {
        for (const c of event.categories) counts.set(c.id, (counts.get(c.id) ?? 0) + 1);
    }
    el.categoryList.querySelectorAll(".category-option").forEach((label) => {
        const n = counts.get(label.dataset.category) ?? 0;
        label.querySelector(".cat-count").textContent = fmtInt.format(n);
        label.classList.toggle("is-empty", n === 0);
    });
}

/** Builds the map legend from the supported categories. */
function renderLegend() {
    const fragment = document.createDocumentFragment();
    for (const category of state.categories) {
        const item = make("li");
        item.append(createShapeIcon(category, 13), category.title);
        fragment.appendChild(item);
    }
    el.mapLegendList.replaceChildren(fragment);
}

/** Renders the event list (most recent first), capped for performance. */
function renderEventList(events) {
    const sorted = [...events].sort((a, b) => (b.latestDate?.getTime() ?? 0) - (a.latestDate?.getTime() ?? 0));
    const shown = sorted.slice(0, MAX_LIST_ITEMS);
    const fragment = document.createDocumentFragment();

    for (const event of shown) {
        const li = make("li");
        const button = make("button", "event-item");
        button.type = "button";
        button.dataset.eventId = event.id;
        if (event.id === state.selectedId) button.setAttribute("aria-current", "true");

        button.style.setProperty("--item-color", event.category.color);

        const meta = make("span", "event-meta");
        meta.append(
            make("span", `meta-status${event.isOpen ? " is-open" : ""}`, event.isOpen ? "Open" : "Closed"),
            make("span", null, event.category.title),
        );
        const when = make("span", null, formatRelative(event.latestDate));
        if (event.latestDate) when.title = formatDateTime(event.latestDate);
        meta.appendChild(when);
        if (event.latest?.magnitudeValue !== null && event.latest?.magnitudeValue !== undefined) {
            meta.appendChild(make("span", "meta-magnitude", formatMagnitude(event.latest)));
        }
        if (!event.latest) meta.appendChild(make("span", null, "no location"));

        const text = make("span");
        text.append(make("span", "event-name", event.title), meta);
        button.append(createShapeIcon(event.category, 16), text);
        button.addEventListener("click", () => selectEvent(event.id, { source: "list" }));

        li.appendChild(button);
        fragment.appendChild(li);
    }

    el.eventList.replaceChildren(fragment);
    el.listCount.textContent = fmtInt.format(events.length);

    const hidden = events.length - shown.length;
    el.listNote.hidden = hidden <= 0;
    el.listNote.textContent = hidden > 0
        ? `Showing the ${fmtInt.format(MAX_LIST_ITEMS)} most recent of ${fmtInt.format(events.length)}. Search or filter to narrow the list — every event is still on the map.`
        : "";

    if (!events.length && state.events.length) {
        el.listNote.hidden = false;
        el.listNote.textContent = "No events match the current filters.";
    }
}

/** Statistics cards, calculated from the loaded API data (not the client filters). */
function renderStats() {
    const openIn = (id) => state.events.filter((e) => e.isOpen && e.categories.some((c) => c.id === id)).length;

    el.statTotal.textContent = fmtInt.format(state.events.length);
    el.statWildfires.textContent = fmtInt.format(openIn("wildfires"));
    el.statStorms.textContent = fmtInt.format(openIn("severeStorms"));
    el.statVolcanoes.textContent = fmtInt.format(openIn("volcanoes"));

    const statusText = el.statusSelect.selectedOptions[0]?.textContent ?? "";
    const periodText = el.periodSelect.selectedOptions[0]?.textContent ?? "";
    el.statTotalNote.textContent = `${statusText} · ${periodText.toLowerCase()}`;

    // Second line on each card: how many were updated in the last 7 days.
    const weekAgo = Date.now() - 7 * 86400000;
    const recent = (list) => list.filter((e) => e.latestDate && e.latestDate.getTime() >= weekAgo).length;
    const openEvents = (id) => state.events.filter((e) => e.isOpen && e.categories.some((c) => c.id === id));

    const categoriesWithEvents = state.categories
        .filter((c) => state.events.some((e) => e.categories.some((ec) => ec.id === c.id))).length;
    setStatSub(el.statTotalSub, recent(state.events), "updated in the last 7 days",
        ` · ${categoriesWithEvents} of ${state.categories.length} categories`);
    setStatSub(el.statWildfiresSub, recent(openEvents("wildfires")), "updated in the last 7 days");
    setStatSub(el.statStormsSub, recent(openEvents("severeStorms")), "updated in the last 7 days");
    setStatSub(el.statVolcanoesSub, recent(openEvents("volcanoes")), "updated in the last 7 days");

    document.querySelectorAll(".stat-value").forEach((node) => node.classList.remove("is-loading"));
}

/** Writes "● 12 updated in the last 7 days" into a stat card's footer line. */
function setStatSub(node, count, text, suffix = "") {
    node.replaceChildren(
        make("span", "trend-dot"),
        make("strong", null, fmtInt.format(count)),
        ` ${text}${suffix}`,
    );
}

/* ---------- Selection & details ---------- */

/**
 * Selects an event: highlights it on the map (with its track if it has
 * several observations), marks it in the list and fills the details panel.
 * `source` is "map", "popup" or "list"; the list also pans/zooms the map.
 */
function selectEvent(id, { source } = {}) {
    const event = state.eventById.get(id);
    if (!event) return;

    state.selectedId = id;
    renderDetails(event);
    drawHighlight(event);

    el.eventList.querySelectorAll(".event-item").forEach((button) => {
        if (button.dataset.eventId === id) {
            button.setAttribute("aria-current", "true");
            if (source !== "list") button.scrollIntoView({ block: "nearest" });
        } else {
            button.removeAttribute("aria-current");
        }
    });

    if (source === "list" && event.latest) {
        // Centre the map on the event, then open its popup straight away
        // (waiting for "moveend" would never fire if the map is already there).
        const target = [event.latest.lat, event.latest.lng];
        map.setView(target, Math.max(map.getZoom(), 6), { animate: true });
        L.popup({ maxWidth: 300, offset: [0, -4], autoPan: false })
            .setLatLng(target)
            .setContent(buildEventPopup(event))
            .openOn(map);
        revealDetailsOnSmallScreens();
    }
}

/**
 * Converts a track's points to [lat, lng] pairs, shifting longitudes by ±360°
 * where a storm crosses the 180° meridian so the line takes the short way
 * instead of wrapping around the globe. Works backwards from the latest
 * point so the end of the track lines up with the event's marker.
 */
function unwrapTrack(points) {
    const path = [];
    let previousLng = null;
    for (let i = points.length - 1; i >= 0; i -= 1) {
        let lng = points[i].lng;
        if (previousLng !== null) {
            while (lng - previousLng > 180) lng -= 360;
            while (lng - previousLng < -180) lng += 360;
        }
        path.unshift([points[i].lat, lng]);
        previousLng = lng;
    }
    return path;
}

/** Draws a ring on the selected event and a track line for multi-point events. */
function drawHighlight(event) {
    highlightLayer.clearLayers();
    if (!event.latest) return;

    if (event.points.length > 1) {
        const path = unwrapTrack(event.points);
        L.polyline(path, {
            color: event.category.color, weight: 2, opacity: 0.9, dashArray: "4 4", interactive: false,
        }).addTo(highlightLayer);
        for (const latLng of path.slice(0, -1)) {
            L.circleMarker(latLng, {
                radius: 3, color: event.category.color, weight: 1, fillOpacity: 0.6, interactive: false,
            }).addTo(highlightLayer);
        }
    }

    L.circleMarker([event.latest.lat, event.latest.lng], {
        radius: 13, color: "#ffffff", weight: 2, fill: false, interactive: false,
    }).addTo(highlightLayer);
}

/** Fills the details panel. All API text goes in via textContent. */
function renderDetails(event) {
    el.detailsEmpty.hidden = true;
    el.detailsContent.hidden = false;
    el.detailsClose.hidden = false;

    el.detailHero.style.setProperty("--hero-color", event.category.color);
    el.detailCategory.replaceChildren(createShapeIcon(event.category, 12),
        event.categories.map((c) => c.title).join(", "));
    el.detailTitle.textContent = event.title;

    const firstDate = event.points[0]?.date;
    el.detailRelative.textContent = event.isOpen && firstDate && event.points.length > 1
        ? `Last reported ${formatRelative(event.latestDate)} · tracked since ${fmtDate.format(firstDate)}`
        : `Last reported ${formatRelative(event.latestDate)}`;

    el.detailZoom.hidden = !event.latest;
    el.detailCopy.hidden = !event.latest;
    el.detailCopy.textContent = "Copy coordinates";
    el.detailCopy.classList.remove("is-done");

    el.detailStatus.textContent = event.isOpen
        ? "Open (ongoing)"
        : `Closed${event.closedDate ? ` · ${fmtDate.format(event.closedDate)}` : ""}`;
    el.detailStatus.className = event.isOpen ? "status-open" : "status-closed";

    el.detailDate.textContent = formatDateTime(event.latestDate);
    el.detailCoords.textContent = event.latest
        ? formatCoords(event.latest.lat, event.latest.lng)
        : "Not available";
    el.detailMagnitude.textContent = formatMagnitude(event.latest);
    el.detailPoints.textContent = event.points.length > 1
        ? `${event.points.length} positions (track shown)`
        : `${event.points.length || "No"} position${event.points.length === 1 ? "" : "s"}`;
    el.detailId.textContent = event.id;

    el.detailDescription.hidden = !event.description;
    el.detailDescription.textContent = event.description;

    const sourceItems = event.sources.map((source) => {
        const li = make("li");
        const a = make("a");
        a.href = source.url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        let host = "";
        try { host = new URL(source.url).hostname; } catch { /* ignore */ }
        a.append(make("span", "source-id", `${source.id} ↗`), make("span", "source-host", host));
        li.appendChild(a);
        return li;
    });
    if (!sourceItems.length) sourceItems.push(make("li", "hint", "No source links provided."));
    el.detailSources.replaceChildren(...sourceItems);

    el.detailEonetLink.hidden = !event.link;
    if (event.link) el.detailEonetLink.href = event.link;
}

/** Copies "lat, lng" of the selected event to the clipboard, with feedback. */
async function copySelectedCoordinates() {
    const event = state.eventById.get(state.selectedId);
    if (!event?.latest) return;
    const text = `${event.latest.lat.toFixed(5)}, ${event.latest.lng.toFixed(5)}`;
    try {
        await navigator.clipboard.writeText(text);
        el.detailCopy.textContent = "Copied ✓";
        el.detailCopy.classList.add("is-done");
    } catch {
        el.detailCopy.textContent = text; // clipboard blocked: show the value instead
    }
    setTimeout(() => {
        el.detailCopy.textContent = "Copy coordinates";
        el.detailCopy.classList.remove("is-done");
    }, 2000);
}

/** Clears the current selection and resets the details panel. */
function clearSelection() {
    state.selectedId = null;
    highlightLayer.clearLayers();
    map.closePopup();
    el.detailsContent.hidden = true;
    el.detailsEmpty.hidden = false;
    el.detailsClose.hidden = true;
    el.eventList.querySelectorAll('[aria-current="true"]').forEach((b) => b.removeAttribute("aria-current"));
}

/** On stacked (mobile/tablet) layouts, bring the details panel into view. */
function revealDetailsOnSmallScreens() {
    if (window.matchMedia("(max-width: 900px)").matches) {
        el.detailsPanel.scrollIntoView({ behavior: "smooth", block: "start" });
    }
}

/* ---------- UI state ---------- */

/** Switches between loading / error / ready states (overlay, status pill, buttons). */
function setUiState(mode, message = "") {
    const loading = mode === "loading";
    const error = mode === "error";

    el.mapLoading.hidden = !loading;
    el.mapError.hidden = !error;
    el.mapErrorText.textContent = error ? message : "";
    el.refreshButton.disabled = loading;
    el.refreshButton.classList.toggle("is-refreshing", loading);
    el.statusSelect.disabled = loading;
    el.periodSelect.disabled = loading;

    el.dataStatus.dataset.state = loading ? "loading" : error ? "error" : "live";
    el.dataStatusText.textContent = loading
        ? "CONNECTING TO NASA EONET"
        : error ? "NASA EONET UNAVAILABLE" : "LIVE NASA EONET DATA";

    if (loading || error) {
        document.querySelectorAll(".stat-sub").forEach((node) => node.replaceChildren());
    }
    if (loading) {
        document.querySelectorAll(".stat-value").forEach((node) => node.classList.add("is-loading"));
        el.mapEmpty.hidden = true;
    }
    if (error) {
        document.querySelectorAll(".stat-value").forEach((node) => {
            node.classList.remove("is-loading");
            node.textContent = "--";
        });
    }
}

/**
 * Closed/all events over "any date" would be tens of MB, so those
 * statuses require a date range. Keeps the date select consistent.
 */
function syncPeriodOptions() {
    const anyDate = el.periodSelect.querySelector('option[value=""]');
    const needsRange = el.statusSelect.value !== "open";
    anyDate.disabled = needsRange;
    if (needsRange && el.periodSelect.value === "") el.periodSelect.value = "30";
    el.periodHint.textContent = needsRange
        ? "Closed and all-status events need a date range (the full history is very large)."
        : "Status and date range reload data from NASA.";
}

/* ---------- Main flows ---------- */

/** Re-applies category/search filters to markers and list (no network). */
function applyClientFilters() {
    const filtered = getFilteredEvents();
    renderMarkers(filtered);
    renderEventList(filtered);

    // Drop the selection if the selected event was filtered out.
    if (state.selectedId && !filtered.some((e) => e.id === state.selectedId)) clearSelection();
}

/**
 * Loads events from EONET for the current status/date range, normalizes
 * them and renders everything. `force` bypasses the in-memory cache.
 */
async function loadEvents({ force = false } = {}) {
    const requestId = ++state.requestId;
    setUiState("loading");

    try {
        if (!state.categories.length) await loadCategories();

        const data = await fetchJson(buildEventsUrl(), { useCache: !force });
        if (requestId !== state.requestId) return; // superseded by a newer request

        if (!data || !Array.isArray(data.events)) {
            throw new Error("NASA EONET's response did not contain an event list.");
        }

        // Normalize and de-duplicate by event ID.
        const byId = new Map();
        for (const raw of data.events) {
            const event = normalizeEvent(raw);
            if (event && event.id && !byId.has(event.id)) byId.set(event.id, event);
        }

        state.events = [...byId.values()];
        state.eventById = byId;

        setUiState("ready");
        el.lastUpdated.textContent = fmtClock.format(new Date());
        el.lastUpdated.dateTime = new Date().toISOString();

        renderStats();
        updateCategoryCounts();
        if (state.selectedId && !byId.has(state.selectedId)) clearSelection();
        applyClientFilters();

        if (!state.events.length) {
            el.mapEmpty.hidden = false;
            el.mapEmpty.textContent = "NASA EONET reported no events for this status and date range.";
        } else {
            el.mapEmpty.textContent = "No events match the current filters.";
        }
    } catch (error) {
        if (requestId !== state.requestId) return;
        console.error("Wildfire & Storm Map:", error);
        setUiState("error", error.message || "Something went wrong while loading events.");
    }
}

/** Resets every filter; reloads from the API only if status/date changed. */
function clearFilters() {
    const needsReload = el.statusSelect.value !== "open" || el.periodSelect.value !== "";

    el.searchInput.value = "";
    el.categoryList.querySelectorAll('input[type="checkbox"]').forEach((input) => { input.checked = true; });
    el.statusSelect.value = "open";
    syncPeriodOptions();
    el.periodSelect.value = "";

    if (needsReload) {
        loadEvents();
    } else {
        applyClientFilters();
    }
}

/* ---------- Event listeners ---------- */

function initEventListeners() {
    el.refreshButton.addEventListener("click", () => loadEvents({ force: true }));
    el.retryButton.addEventListener("click", () => loadEvents({ force: true }));

    el.searchInput.addEventListener("input", debounce(applyClientFilters, SEARCH_DEBOUNCE_MS));

    el.statusSelect.addEventListener("change", () => {
        syncPeriodOptions();
        loadEvents();
    });
    el.periodSelect.addEventListener("change", () => loadEvents());
    el.clearFilters.addEventListener("click", clearFilters);

    el.detailsClose.addEventListener("click", clearSelection);
    el.detailZoom.addEventListener("click", () => {
        const event = state.eventById.get(state.selectedId);
        if (event?.latest) map.setView([event.latest.lat, event.latest.lng], Math.max(map.getZoom(), 7));
        if (window.matchMedia("(max-width: 900px)").matches) el.map.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    el.detailCopy.addEventListener("click", copySelectedCoordinates);
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && state.selectedId) clearSelection();
    });

    // Mobile navigation toggle
    el.navToggle.addEventListener("click", () => {
        const open = el.navToggle.getAttribute("aria-expanded") !== "true";
        el.navToggle.setAttribute("aria-expanded", String(open));
        el.mainNav.classList.toggle("is-open", open);
    });
    el.mainNav.querySelectorAll("a").forEach((link) => {
        link.addEventListener("click", () => {
            el.navToggle.setAttribute("aria-expanded", "false");
            el.mainNav.classList.remove("is-open");
        });
    });

    // Leaflet needs to recalculate its size when the layout changes.
    window.addEventListener("resize", debounce(() => map.invalidateSize(), 150));
}

/* ---------- Start ---------- */

document.addEventListener("DOMContentLoaded", () => {
    if (typeof L === "undefined") {
        el.mapLoading.hidden = true;
        el.mapError.hidden = false;
        el.mapErrorText.textContent = "The map library (Leaflet) could not be loaded. Check your internet connection and reload the page.";
        return;
    }

    initMap();
    syncPeriodOptions();
    initEventListeners();
    loadEvents();
});
