/* =========================================================
   Asteroid Tracker — Earth & Space Explorer
   Data source: NASA Near Earth Object Web Service (NeoWs)
   https://api.nasa.gov/
   ========================================================= */

"use strict";

/* ---------- Configuration ---------- */

// DEMO_KEY is rate-limited (roughly 30 requests/hour and 50/day per IP).
// Replace it with your own free key from https://api.nasa.gov/ for heavier use.
const API_KEY = "DEMO_KEY";
const API_URL = "https://api.nasa.gov/neo/rest/v1/feed";
const MAX_RANGE_DAYS = 7;          // NeoWs feed limit
const REQUEST_TIMEOUT_MS = 20000;  // abort slow requests after 20 s
const CACHE_PREFIX = "neows-feed:"; // sessionStorage key prefix

/* ---------- DOM references ---------- */

const elements = {
    dataStatus: document.getElementById("data-status"),
    dataStatusText: document.getElementById("data-status-text"),
    dateForm: document.getElementById("date-form"),
    startDate: document.getElementById("start-date"),
    endDate: document.getElementById("end-date"),
    loadButton: document.getElementById("load-button"),
    dateRange: document.getElementById("date-range"),

    totalCount: document.getElementById("total-count"),
    hazardCount: document.getElementById("hazard-count"),
    hazardDetail: document.getElementById("hazard-detail"),
    closestDistance: document.getElementById("closest-distance"),
    closestDetail: document.getElementById("closest-detail"),
    largestSize: document.getElementById("largest-size"),
    largestDetail: document.getElementById("largest-detail"),
    closestContext: document.getElementById("closest-context"),
    largestContext: document.getElementById("largest-context"),
    statValues: document.querySelectorAll(".stat-value"),
    presetButtons: document.querySelectorAll("[data-preset]"),

    dailyChart: document.getElementById("daily-chart"),
    closestChart: document.getElementById("closest-chart"),
    tooltip: document.getElementById("chart-tooltip"),
    updatedAt: document.getElementById("updated-at"),
    sortHeaders: document.querySelectorAll("th[data-sort]"),

    resultCount: document.getElementById("result-count"),
    searchInput: document.getElementById("search-input"),
    sortSelect: document.getElementById("sort-select"),
    hazardFilter: document.getElementById("hazard-filter"),

    loading: document.getElementById("loading"),
    errorMessage: document.getElementById("error-message"),
    errorText: document.getElementById("error-text"),
    retryButton: document.getElementById("retry-button"),
    emptyMessage: document.getElementById("empty-message"),
    tableWrapper: document.getElementById("table-wrapper"),
    tableBody: document.getElementById("asteroid-table"),
};

/* ---------- Application state ---------- */

const state = {
    asteroids: [],      // normalized asteroid objects for the loaded range
    isLoaded: false,    // true only after a successful load (guards renderTable)
    requestId: 0,       // used to ignore responses from outdated requests
    range: null,        // { start, end } of the loaded data ("YYYY-MM-DD")
    sortKey: "date",    // active sort column
    sortDir: "asc",     // "asc" or "desc"
};

/* ---------- Number & date formatting ---------- */

const formatInteger = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const formatDecimal = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatSize = new Intl.NumberFormat("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const formatDisplayDate = new Intl.DateTimeFormat("en-US", {
    year: "numeric", month: "short", day: "numeric", timeZone: "UTC",
});
const formatShortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const formatWeekday = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });
const formatTime = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

/**
 * Converts a Date to a "YYYY-MM-DD" string using the user's local calendar day,
 * which is the format the NeoWs API expects.
 */
function toISODate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

/**
 * Parses a "YYYY-MM-DD" string into a UTC Date (avoids timezone drift
 * when comparing or displaying calendar dates).
 */
function parseISODate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isNaN(date.getTime()) ? null : date;
}

/** Formats a "YYYY-MM-DD" string as e.g. "Dec 22, 2026". */
function prettyDate(value) {
    const date = parseISODate(value);
    return date ? formatDisplayDate.format(date) : value;
}

/** Returns a number, or null when the API value is missing or not numeric. */
function toNumber(value) {
    const number = Number.parseFloat(value);
    return Number.isFinite(number) ? number : null;
}

/** Formats a number for display, falling back to an em dash for missing data. */
function display(value, formatter) {
    return value === null ? "—" : formatter.format(value);
}

/* ---------- Data fetching ---------- */

/**
 * Fetches the NeoWs feed for a date range using async/await.
 * Results are cached in sessionStorage so page reloads (e.g. Live Server
 * auto-refresh) don't use up the DEMO_KEY rate limit.
 * Resolves to { data, savedAt, fromCache }.
 * Throws an Error with a user-friendly message on failure.
 */
async function fetchAsteroidFeed(startDate, endDate) {
    const cacheKey = `${CACHE_PREFIX}${startDate}:${endDate}`;
    const cached = readCache(cacheKey);
    if (cached?.data && cached.savedAt) {
        return { data: cached.data, savedAt: cached.savedAt, fromCache: true };
    }

    const params = new URLSearchParams({
        start_date: startDate,
        end_date: endDate,
        api_key: API_KEY,
    });

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    let response;
    try {
        response = await fetch(`${API_URL}?${params}`, { signal: controller.signal });
    } catch (error) {
        if (error.name === "AbortError") {
            throw new Error("NASA's server took too long to respond. Please try again.");
        }
        throw new Error("Could not reach NASA's API. Check your internet connection and try again.");
    } finally {
        clearTimeout(timeoutId);
    }

    if (!response.ok) {
        throw new Error(await describeHttpError(response));
    }

    let data;
    try {
        data = await response.json();
    } catch {
        throw new Error("NASA returned data in an unexpected format.");
    }

    if (!data || typeof data.near_earth_objects !== "object" || data.near_earth_objects === null) {
        throw new Error("NASA's response did not contain any asteroid data.");
    }

    const savedAt = Date.now();
    writeCache(cacheKey, { data, savedAt });
    return { data, savedAt, fromCache: false };
}

/** Builds a readable error message from a failed HTTP response. */
async function describeHttpError(response) {
    if (response.status === 429) {
        return "NASA's DEMO_KEY rate limit has been reached. Wait a while and try again, or use your own free API key from api.nasa.gov.";
    }
    if (response.status === 403) {
        return "The NASA API key was rejected. Check the API_KEY value in script.js.";
    }

    // NeoWs often explains 400 errors (e.g. invalid date range) in the body.
    let detail = "";
    try {
        const body = await response.json();
        detail = body.error_message || body.error?.message || "";
    } catch {
        /* body was not JSON — ignore */
    }

    if (response.status >= 500) {
        return "NASA's API is temporarily unavailable. Please try again in a few minutes.";
    }
    return `NASA's API returned an error (${response.status})${detail ? `: ${detail}` : "."}`;
}

/** Reads a cached feed response, ignoring storage errors (e.g. private mode). */
function readCache(key) {
    try {
        const raw = sessionStorage.getItem(key);
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
}

/** Stores a feed response in sessionStorage, ignoring quota/storage errors. */
function writeCache(key, data) {
    try {
        sessionStorage.setItem(key, JSON.stringify(data));
    } catch {
        /* storage unavailable or full — caching is optional */
    }
}

/* ---------- Data normalization ---------- */

/**
 * Converts the raw NeoWs response into a flat array of plain objects
 * with numeric fields, so the rest of the app never touches the raw
 * API shape (where numbers arrive as strings and data is grouped by date).
 */
function normalizeFeed(data) {
    const asteroids = [];

    for (const neoList of Object.values(data.near_earth_objects)) {
        if (!Array.isArray(neoList)) continue;

        for (const neo of neoList) {
            const approach = Array.isArray(neo.close_approach_data) ? neo.close_approach_data[0] : null;
            if (!approach) continue;

            const diameter = neo.estimated_diameter?.kilometers ?? {};

            asteroids.push({
                id: String(neo.id ?? ""),
                name: String(neo.name ?? "Unknown").trim(),
                url: safeNasaUrl(neo.nasa_jpl_url),
                isHazardous: neo.is_potentially_hazardous_asteroid === true,
                approachDate: String(approach.close_approach_date ?? ""),
                approachTimestamp: toNumber(approach.epoch_date_close_approach) ?? 0,
                approachLabel: String(approach.close_approach_date_full ?? approach.close_approach_date ?? ""),
                diameterMinKm: toNumber(diameter.estimated_diameter_min),
                diameterMaxKm: toNumber(diameter.estimated_diameter_max),
                velocityKmh: toNumber(approach.relative_velocity?.kilometers_per_hour),
                distanceKm: toNumber(approach.miss_distance?.kilometers),
                distanceLunar: toNumber(approach.miss_distance?.lunar),
                orbitingBody: String(approach.orbiting_body ?? ""),
            });
        }
    }

    return asteroids;
}

/**
 * Only allows links that point to NASA domains over http(s), upgraded to https.
 * Prevents javascript: or other unexpected URLs from ever reaching an href.
 */
function safeNasaUrl(value) {
    try {
        const url = new URL(String(value));
        const host = url.hostname.toLowerCase();
        const isNasa = host === "nasa.gov" || host.endsWith(".nasa.gov");
        if (!isNasa || !["http:", "https:"].includes(url.protocol)) return null;
        url.protocol = "https:";
        return url.href;
    } catch {
        return null;
    }
}

/* ---------- Statistics ---------- */

/**
 * Calculates the summary cards from the full dataset (not the filtered view),
 * so the cards always describe the whole selected date range.
 */
function renderStats(asteroids) {
    const hazardous = asteroids.filter((a) => a.isHazardous);

    const closest = minBy(asteroids, (a) => a.distanceKm);
    const largest = maxBy(asteroids, (a) => a.diameterMaxKm);

    elements.totalCount.textContent = formatInteger.format(asteroids.length);
    elements.hazardCount.textContent = formatInteger.format(hazardous.length);

    const share = asteroids.length ? (hazardous.length / asteroids.length) * 100 : 0;
    elements.hazardDetail.textContent = asteroids.length
        ? `${share.toFixed(1)}% of all close approaches`
        : "NASA hazard classification";

    if (closest) {
        elements.closestDistance.textContent = `${display(closest.distanceLunar, formatDecimal)} LD`;
        elements.closestDetail.textContent =
            `${closest.name} · ${display(closest.distanceKm, formatInteger)} km`;
        elements.closestContext.textContent = describeDistance(closest.distanceLunar);
    } else {
        elements.closestDistance.textContent = "--";
        elements.closestDetail.textContent = "Distance in lunar distances (LD)";
        elements.closestContext.textContent = "";
    }

    if (largest) {
        elements.largestSize.textContent = `${display(largest.diameterMaxKm, formatSize)} km`;
        elements.largestDetail.textContent = `${largest.name} · max. estimated diameter`;
        elements.largestContext.textContent = describeSize(largest.diameterMaxKm);
    } else {
        elements.largestSize.textContent = "--";
        elements.largestDetail.textContent = "Max. estimated diameter in km";
        elements.largestContext.textContent = "";
    }
}

/** Puts a miss distance (in lunar distances) into everyday terms. */
function describeDistance(lunar) {
    if (lunar === null) return "";
    if (lunar < 1) return "Closer than the Moon!";
    return `${formatDecimal.format(lunar)}× farther than the Moon`;
}

// Familiar landmarks used to give asteroid sizes a sense of scale (metres).
const SIZE_REFERENCES = [
    { metres: 828, label: "the Burj Khalifa's height" },
    { metres: 330, label: "the Eiffel Tower's height" },
    { metres: 105, label: "a football pitch's length" },
    { metres: 12, label: "a city bus" },
];

/** Compares a diameter in km with the largest landmark it exceeds. */
function describeSize(km) {
    if (km === null) return "";
    const metres = km * 1000;
    const ref = SIZE_REFERENCES.find((r) => metres >= r.metres) ?? SIZE_REFERENCES[SIZE_REFERENCES.length - 1];
    const ratio = metres / ref.metres;
    return `≈ ${ratio >= 10 ? formatInteger.format(ratio) : ratio.toFixed(1)}× ${ref.label}`;
}

/** Returns the item with the smallest non-null value, or null. */
function minBy(items, getValue) {
    let best = null;
    for (const item of items) {
        const value = getValue(item);
        if (value !== null && (best === null || value < getValue(best))) best = item;
    }
    return best;
}

/** Returns the item with the largest non-null value, or null. */
function maxBy(items, getValue) {
    let best = null;
    for (const item of items) {
        const value = getValue(item);
        if (value !== null && (best === null || value > getValue(best))) best = item;
    }
    return best;
}

/* ---------- Search, filter & sort ---------- */

// Each sort key maps to the value it sorts by, plus its most useful default
// direction (e.g. "size" starts largest-first, "distance" closest-first).
const SORT_KEYS = {
    date: { value: (a) => a.approachTimestamp, defaultDir: "asc" },
    distance: { value: (a) => a.distanceKm, defaultDir: "asc" },
    size: { value: (a) => a.diameterMaxKm, defaultDir: "desc" },
    velocity: { value: (a) => a.velocityKmh, defaultDir: "desc" },
    name: { value: (a) => a.name.replace(/[()]/g, "").toLowerCase(), defaultDir: "asc" },
};

/**
 * Builds a comparator for the active sort key and direction.
 * Missing values always sort last, whichever direction is chosen.
 */
function makeComparator(key, dir) {
    const getValue = (SORT_KEYS[key] ?? SORT_KEYS.date).value;
    const sign = dir === "desc" ? -1 : 1;

    return (a, b) => {
        const x = getValue(a);
        const y = getValue(b);
        if (x === null && y === null) return 0;
        if (x === null) return 1;
        if (y === null) return -1;
        if (typeof x === "string") return x.localeCompare(y, "en", { numeric: true }) * sign;
        return (x - y) * sign;
    };
}

/** Changes the sort; clicking the active column again flips its direction. */
function setSort(key, { toggle = false } = {}) {
    if (!SORT_KEYS[key]) return;
    if (toggle && state.sortKey === key) {
        state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
    } else {
        state.sortKey = key;
        state.sortDir = SORT_KEYS[key].defaultDir;
    }
    elements.sortSelect.value = key;
    updateSortHeaders();
    renderTable();
}

/** Reflects the active sort in the table headers (aria-sort drives the arrows). */
function updateSortHeaders() {
    elements.sortHeaders.forEach((th) => {
        if (th.dataset.sort === state.sortKey) {
            th.setAttribute("aria-sort", state.sortDir === "asc" ? "ascending" : "descending");
        } else {
            th.removeAttribute("aria-sort");
        }
    });
}

/**
 * Applies the current search text, hazard filter and sort order
 * to the loaded asteroids and returns a new array (state is not mutated).
 */
function getVisibleAsteroids() {
    const query = elements.searchInput.value.trim().toLowerCase();
    const hazardousOnly = elements.hazardFilter.checked;
    const sorter = makeComparator(state.sortKey, state.sortDir);

    return state.asteroids
        .filter((a) => !hazardousOnly || a.isHazardous)
        .filter((a) => !query || a.name.toLowerCase().includes(query) || a.id.includes(query))
        .sort(sorter);
}

/* ---------- Rendering ---------- */

/**
 * Renders the asteroid table. Every value is written with textContent
 * (never innerHTML), so API data cannot inject HTML or scripts.
 */
function renderTable() {
    if (!state.isLoaded) return; // nothing to show while loading or after an error

    const visible = getVisibleAsteroids();
    const fragment = document.createDocumentFragment();

    for (const asteroid of visible) {
        fragment.appendChild(createRow(asteroid));
    }

    elements.tableBody.replaceChildren(fragment);

    const total = state.asteroids.length;
    elements.resultCount.textContent = visible.length === total
        ? `${formatInteger.format(total)} asteroids`
        : `Showing ${formatInteger.format(visible.length)} of ${formatInteger.format(total)}`;

    const isEmpty = visible.length === 0;
    elements.emptyMessage.textContent = total === 0
        ? "NASA reported no close approaches in this date range."
        : "No asteroids match your search or filter.";
    elements.emptyMessage.hidden = !isEmpty;
    elements.tableWrapper.hidden = isEmpty;
}

/** Builds one <tr> for an asteroid using safe DOM methods. */
function createRow(asteroid) {
    const row = document.createElement("tr");
    if (asteroid.isHazardous) row.classList.add("is-hazard");

    // Name cell (links to NASA JPL's Small-Body Database when available)
    const nameCell = createCell("Asteroid");
    nameCell.classList.add("asteroid-name");
    const nameWrap = document.createElement("span");
    if (asteroid.url) {
        const link = document.createElement("a");
        link.href = asteroid.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = asteroid.name;
        link.setAttribute("aria-label", `${asteroid.name} (opens NASA JPL page in a new tab)`);
        nameWrap.appendChild(link);
    } else {
        nameWrap.textContent = asteroid.name;
    }
    const idText = document.createElement("span");
    idText.className = "subtext";
    idText.textContent = `ID ${asteroid.id}`;
    nameWrap.appendChild(idText);
    nameCell.appendChild(nameWrap);
    row.appendChild(nameCell);

    // Approach date
    const dateCell = createCell("Approach Date", prettyDate(asteroid.approachDate));
    if (asteroid.approachLabel.includes(" ")) {
        const time = document.createElement("span");
        time.className = "subtext";
        time.textContent = `${asteroid.approachLabel.split(" ")[1]} UTC`;
        dateCell.appendChild(time);
    }
    row.appendChild(dateCell);

    // Estimated size range
    const sizeText = asteroid.diameterMinKm === null || asteroid.diameterMaxKm === null
        ? "—"
        : `${formatSize.format(asteroid.diameterMinKm)} – ${formatSize.format(asteroid.diameterMaxKm)}`;
    row.appendChild(createCell("Size (km)", sizeText));

    // Velocity
    row.appendChild(createCell("Velocity (km/h)", display(asteroid.velocityKmh, formatInteger)));

    // Miss distance (km + lunar distances)
    const distanceCell = createCell("Distance (km)", display(asteroid.distanceKm, formatInteger));
    if (asteroid.distanceLunar !== null) {
        const lunar = document.createElement("span");
        lunar.className = "subtext";
        lunar.textContent = `${formatDecimal.format(asteroid.distanceLunar)} LD`;
        distanceCell.appendChild(lunar);
    }
    row.appendChild(distanceCell);

    // Hazard status badge
    const statusCell = createCell("Status");
    const badge = document.createElement("span");
    badge.className = `badge ${asteroid.isHazardous ? "hazard" : "safe"}`;
    badge.textContent = asteroid.isHazardous ? "⚠ Hazardous" : "Not hazardous";
    statusCell.appendChild(badge);
    row.appendChild(statusCell);

    return row;
}

/**
 * Creates a <td>. data-label is used by the mobile CSS to show
 * the column name next to each value when rows become cards.
 */
function createCell(label, text) {
    const cell = document.createElement("td");
    cell.dataset.label = label;
    if (text !== undefined) {
        const value = document.createElement("span");
        value.textContent = text;
        cell.appendChild(value);
    }
    return cell;
}

/* ---------- UI state helpers ---------- */

/** Switches the page between loading, error and ready states. */
function setUiState(mode, message = "") {
    const isLoading = mode === "loading";
    const isError = mode === "error";

    elements.loading.hidden = !isLoading;
    elements.errorMessage.hidden = !isError;
    elements.errorText.textContent = isError ? message : "";
    elements.loadButton.disabled = isLoading;
    elements.dateForm.setAttribute("aria-busy", String(isLoading));

    if (isLoading || isError) {
        elements.tableWrapper.hidden = true;
        elements.emptyMessage.hidden = true;
    }

    const statusText = { loading: "CONNECTING TO NASA", error: "NASA DATA OFFLINE", ready: "LIVE NASA DATA" };
    elements.dataStatus.dataset.state = isLoading ? "loading" : isError ? "error" : "live";
    elements.dataStatusText.textContent = statusText[mode] ?? statusText.ready;
}

/**
 * Resets the stat cards and charts to placeholders. While loading,
 * the stat values show a shimmer instead of "--".
 */
function resetStats(isLoading = false) {
    renderStats([]);
    elements.totalCount.textContent = "--";
    elements.hazardCount.textContent = "--";
    elements.resultCount.textContent = "";
    elements.updatedAt.textContent = "";
    elements.statValues.forEach((el) => el.classList.toggle("is-loading", isLoading));
    const chartMessage = isLoading ? "Loading…" : "No data to chart.";
    showChartMessage(elements.dailyChart, chartMessage);
    showChartMessage(elements.closestChart, chartMessage);
}

/* ---------- Charts ---------- */

/** Replaces a chart's contents with a short status message. */
function showChartMessage(container, text) {
    const message = document.createElement("p");
    message.className = "chart-empty";
    message.textContent = text;
    container.replaceChildren(message);
}

/** Lists every "YYYY-MM-DD" date from start to end (inclusive). */
function datesInRange(start, end) {
    const dates = [];
    const current = parseISODate(start);
    const last = parseISODate(end);
    while (current && last && current <= last) {
        dates.push(current.toISOString().slice(0, 10));
        current.setUTCDate(current.getUTCDate() + 1);
    }
    return dates;
}

/**
 * Stacked column chart: one column per day, split into hazardous (top)
 * and not-hazardous (bottom) segments. Days with no flybys still appear.
 */
function renderDailyChart(asteroids, range) {
    const counts = new Map(datesInRange(range.start, range.end).map((d) => [d, { safe: 0, hazard: 0 }]));
    for (const a of asteroids) {
        if (!counts.has(a.approachDate)) counts.set(a.approachDate, { safe: 0, hazard: 0 });
        counts.get(a.approachDate)[a.isHazardous ? "hazard" : "safe"] += 1;
    }

    const days = [...counts.entries()].sort(([a], [b]) => a.localeCompare(b));
    const maxTotal = Math.max(1, ...days.map(([, c]) => c.safe + c.hazard));
    const fragment = document.createDocumentFragment();

    for (const [date, { safe, hazard }] of days) {
        const total = safe + hazard;
        const parsed = parseISODate(date);

        const col = document.createElement("div");
        col.className = "day-col";
        col.setAttribute("role", "listitem");
        col.tabIndex = 0;
        col.setAttribute("aria-label",
            `${prettyDate(date)}: ${total} flybys, ${hazard} hazardous, ${safe} not hazardous`);

        const plot = document.createElement("div");
        plot.className = "day-plot";

        const totalLabel = document.createElement("span");
        totalLabel.className = "day-total";
        totalLabel.textContent = formatInteger.format(total);
        totalLabel.setAttribute("aria-hidden", "true");

        // 85% leaves headroom for the total label above the tallest column.
        const stack = document.createElement("div");
        stack.className = "day-stack";
        stack.style.height = `${(total / maxTotal) * 85}%`;

        if (hazard) stack.appendChild(createSegment("hazard-fill", hazard));
        if (safe) stack.appendChild(createSegment("safe-fill", safe));

        plot.append(totalLabel, stack);

        const label = document.createElement("span");
        label.className = "day-label";
        label.setAttribute("aria-hidden", "true");
        const weekday = document.createElement("strong");
        weekday.textContent = parsed ? formatWeekday.format(parsed) : "";
        label.append(weekday, parsed ? formatShortDate.format(parsed) : date);

        col.append(plot, label);
        attachTooltip(col, () => ({
            title: prettyDate(date),
            rows: [
                { label: "Total flybys", value: formatInteger.format(total) },
                { label: "Hazardous", value: formatInteger.format(hazard), color: "var(--series-hazard)" },
                { label: "Not hazardous", value: formatInteger.format(safe), color: "var(--series-safe)" },
            ],
        }));
        fragment.appendChild(col);
    }

    elements.dailyChart.replaceChildren(fragment);
}

/** One coloured segment of a stacked column; flex-grow makes it proportional. */
function createSegment(className, count) {
    const segment = document.createElement("div");
    segment.className = `day-segment ${className}`;
    segment.style.flexGrow = String(count);
    return segment;
}

/**
 * Horizontal bar chart of the 8 closest flybys, measured in lunar distances.
 * Hazardous asteroids are red and also marked with "⚠" so colour isn't the only cue.
 */
function renderClosestChart(asteroids) {
    const closest = asteroids
        .filter((a) => a.distanceLunar !== null)
        .sort((a, b) => a.distanceLunar - b.distanceLunar)
        .slice(0, 8);

    if (!closest.length) {
        showChartMessage(elements.closestChart, "No flybys to chart.");
        return;
    }

    const maxLunar = Math.max(...closest.map((a) => a.distanceLunar));
    const fragment = document.createDocumentFragment();

    for (const a of closest) {
        const row = document.createElement("div");
        row.className = "flyby-row";
        row.setAttribute("role", "listitem");
        row.tabIndex = 0;
        row.setAttribute("aria-label",
            `${a.name}${a.isHazardous ? ", potentially hazardous" : ""}: ${formatDecimal.format(a.distanceLunar)} lunar distances on ${prettyDate(a.approachDate)}`);

        const name = document.createElement("span");
        name.className = "flyby-name";
        name.textContent = `${a.isHazardous ? "⚠ " : ""}${a.name}`;
        name.setAttribute("aria-hidden", "true");

        const track = document.createElement("div");
        track.className = "flyby-track";
        track.setAttribute("aria-hidden", "true");

        // Scale to 78% of the track so the value label always fits beside the bar.
        const bar = document.createElement("span");
        bar.className = `flyby-bar${a.isHazardous ? " hazard-fill" : ""}`;
        bar.style.width = `${(a.distanceLunar / maxLunar) * 78}%`;

        const value = document.createElement("span");
        value.className = "flyby-value";
        value.textContent = `${formatDecimal.format(a.distanceLunar)} LD`;

        track.append(bar, value);
        row.append(name, track);
        attachTooltip(row, () => ({
            title: a.name,
            rows: [
                { label: "Miss distance", value: `${formatDecimal.format(a.distanceLunar)} LD`,
                    color: a.isHazardous ? "var(--series-hazard)" : "var(--series-safe)" },
                { label: "In km", value: display(a.distanceKm, formatInteger) },
                { label: "Velocity", value: `${display(a.velocityKmh, formatInteger)} km/h` },
                { label: "Date", value: prettyDate(a.approachDate) },
                { label: "Status", value: a.isHazardous ? "⚠ Potentially hazardous" : "Not hazardous" },
            ],
        }));
        fragment.appendChild(row);
    }

    elements.closestChart.replaceChildren(fragment);
}

/**
 * Wires a chart mark to the shared tooltip on hover and keyboard focus.
 * getContent returns { title, rows: [{ label, value, color? }] }; all text
 * is inserted with textContent.
 */
function attachTooltip(target, getContent) {
    const show = (x, y) => {
        const { title, rows } = getContent();
        const heading = document.createElement("div");
        heading.className = "tooltip-title";
        heading.textContent = title;

        const lines = rows.map(({ label, value, color }) => {
            const line = document.createElement("div");
            line.className = "tooltip-row";
            if (color) {
                const key = document.createElement("span");
                key.className = "tooltip-key";
                key.style.background = color;
                line.appendChild(key);
            }
            const strong = document.createElement("strong");
            strong.textContent = value;
            line.append(strong, ` ${label}`);
            return line;
        });

        elements.tooltip.replaceChildren(heading, ...lines);
        elements.tooltip.hidden = false;
        positionTooltip(x, y);
    };
    const hide = () => { elements.tooltip.hidden = true; };

    target.addEventListener("pointermove", (e) => show(e.clientX, e.clientY));
    target.addEventListener("pointerleave", hide);
    target.addEventListener("focus", () => {
        const box = target.getBoundingClientRect();
        show(box.left + box.width / 2, box.top);
    });
    target.addEventListener("blur", hide);
}

/** Places the tooltip near (x, y) while keeping it inside the viewport. */
function positionTooltip(x, y) {
    const tip = elements.tooltip;
    const { width, height } = tip.getBoundingClientRect();
    const margin = 12;
    let left = x + margin;
    let top = y - height - margin;
    if (left + width > window.innerWidth - margin) left = x - width - margin;
    if (top < margin) top = y + margin;
    tip.style.left = `${Math.max(margin, left)}px`;
    tip.style.top = `${Math.max(margin, top)}px`;
}

/* ---------- Date range validation ---------- */

/**
 * Validates the selected date range against the API rules.
 * Returns an error message, or an empty string when the range is valid.
 */
function validateRange(start, end) {
    const startDate = parseISODate(start);
    const endDate = parseISODate(end);

    if (!startDate || !endDate) return "Please choose a valid start and end date.";
    if (endDate < startDate) return "The end date must be on or after the start date.";

    const days = (endDate - startDate) / 86400000;
    if (days > MAX_RANGE_DAYS) return `NASA's feed allows a maximum of ${MAX_RANGE_DAYS} days. Please shorten the range.`;

    return "";
}

/* ---------- Main load flow ---------- */

/**
 * Loads asteroids for the selected dates: validates input, fetches,
 * normalizes, then renders stats and the table. Handles all failures.
 */
async function loadAsteroids() {
    const start = elements.startDate.value;
    const end = elements.endDate.value;

    const validationError = validateRange(start, end);
    if (validationError) {
        state.requestId++; // cancel any in-flight request
        state.isLoaded = false;
        resetStats(false);
        setUiState("error", validationError);
        elements.dateRange.textContent = "Invalid date range.";
        return;
    }

    const requestId = ++state.requestId;
    state.isLoaded = false;
    elements.dateRange.textContent = `Showing close approaches from ${prettyDate(start)} to ${prettyDate(end)}`;
    resetStats(true);
    setUiState("loading");

    try {
        const { data, savedAt, fromCache } = await fetchAsteroidFeed(start, end);
        if (requestId !== state.requestId) return; // a newer request has started

        state.asteroids = normalizeFeed(data);
        state.range = { start, end };
        state.isLoaded = true;
        setUiState("ready");
        elements.statValues.forEach((el) => el.classList.remove("is-loading"));
        renderStats(state.asteroids);
        renderDailyChart(state.asteroids, state.range);
        renderClosestChart(state.asteroids);
        renderTable();
        elements.updatedAt.textContent =
            `${fromCache ? "Cached · fetched" : "Fetched"} ${formatTime.format(new Date(savedAt))}`;
    } catch (error) {
        if (requestId !== state.requestId) return;

        console.error("Asteroid Tracker:", error);
        state.asteroids = [];
        resetStats(false);
        setUiState("error", error.message || "Something went wrong while loading asteroid data.");
    }
}

/** Returns a debounced version of fn that waits `delay` ms between calls. */
function debounce(fn, delay) {
    let timer;
    return (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), delay);
    };
}

/**
 * Applies a quick date range: "today", "next7" (today + 6 days)
 * or "last7" (6 days ago to today), and highlights its chip.
 */
function applyPreset(preset) {
    const today = new Date();
    const start = new Date(today);
    const end = new Date(today);

    if (preset === "next7") end.setDate(today.getDate() + (MAX_RANGE_DAYS - 1));
    if (preset === "last7") start.setDate(today.getDate() - (MAX_RANGE_DAYS - 1));

    elements.startDate.value = toISODate(start);
    elements.endDate.value = toISODate(end);
    markActivePreset(preset);
}

/** Highlights the active preset chip (or none when dates are edited by hand). */
function markActivePreset(preset) {
    elements.presetButtons.forEach((button) => {
        button.setAttribute("aria-pressed", String(button.dataset.preset === preset));
    });
}

/* ---------- Event listeners ---------- */

function initEventListeners() {
    elements.dateForm.addEventListener("submit", (event) => {
        event.preventDefault();
        loadAsteroids();
    });

    elements.retryButton.addEventListener("click", loadAsteroids);

    // Search re-renders after the user pauses typing.
    elements.searchInput.addEventListener("input", debounce(renderTable, 200));
    elements.sortSelect.addEventListener("change", () => setSort(elements.sortSelect.value));
    elements.hazardFilter.addEventListener("change", renderTable);

    // Clickable column headers: click to sort, click again to reverse.
    elements.sortHeaders.forEach((th) => {
        th.querySelector("button").addEventListener("click", () => setSort(th.dataset.sort, { toggle: true }));
    });

    elements.presetButtons.forEach((button) => {
        button.addEventListener("click", () => {
            applyPreset(button.dataset.preset);
            loadAsteroids();
        });
    });

    // Editing a date by hand means no preset is active any more.
    [elements.startDate, elements.endDate].forEach((input) => {
        input.addEventListener("input", () => markActivePreset(null));
    });

    // Hide the tooltip when the page scrolls under it.
    window.addEventListener("scroll", () => { elements.tooltip.hidden = true; }, { passive: true });
}

/* ---------- Start ---------- */

document.addEventListener("DOMContentLoaded", () => {
    applyPreset("next7");
    updateSortHeaders();
    initEventListeners();
    loadAsteroids();
});
