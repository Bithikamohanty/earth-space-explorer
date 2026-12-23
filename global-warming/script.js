/* =========================================================
   Global Warming Visualiser — Earth & Space Explorer
   Data: NASA GISS Surface Temperature Analysis (GISTEMP v4)

   NASA's data server (data.giss.nasa.gov) does not send CORS
   headers, so a browser page cannot read it directly. The official
   CSV files are therefore bundled, unmodified, in ./data and loaded
   from there. Everything shown is computed from those files at
   runtime; nothing is hard-coded or invented.
   ========================================================= */

"use strict";

/* ---------------- Configuration ---------------- */

const DATA_FILES = {
    // Global land–ocean index: monthly + annual (J-D) anomalies
    global: "data/GLB.Ts+dSST.csv",
    // Annual zonal means: hemispheres and 8 latitude bands
    zonal: "data/ZonAnn.Ts+dSST.csv",
    // NASA's own LOWESS-smoothed annual series (used for the trend line)
    lowess: "data/graph.csv",
};

// "Last-Modified" date reported by NASA for the bundled files.
// Update this if you refresh the files in ./data.
const SNAPSHOT_DATE = "9 Dec 2026";

// GISTEMP v4 reports anomalies relative to the 1951–1980 mean
// (https://data.giss.nasa.gov/gistemp/).
const BASELINE = { start: 1951, end: 1980, label: "1951–1980" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Zonal bands from north to south, as named in ZonAnn.Ts+dSST.csv
const BANDS = [
    { key: "64N-90N", label: "64–90°N", min: 64, max: 90 },
    { key: "44N-64N", label: "44–64°N", min: 44, max: 64 },
    { key: "24N-44N", label: "24–44°N", min: 24, max: 44 },
    { key: "EQU-24N", label: "0–24°N", min: 0, max: 24 },
    { key: "24S-EQU", label: "0–24°S", min: -24, max: 0 },
    { key: "44S-24S", label: "24–44°S", min: -44, max: -24 },
    { key: "64S-44S", label: "44–64°S", min: -64, max: -44 },
    { key: "90S-64S", label: "64–90°S", min: -90, max: -64 },
];

// Diverging blue → neutral → red ramp (ColorBrewer RdBu, the scale used
// for classic warming stripes). The midpoint is neutral, not a hue.
const DIVERGING = [
    "#08306b", "#08519c", "#2171b5", "#4292c6", "#6baed6", "#9ecae1", "#c6dbef", "#e8eef4",
    "#f6e8e1", "#fcbba1", "#fc9272", "#fb6a4a", "#ef3b2c", "#cb181d", "#a50f15", "#67000d",
];
// The globe sits on a dark background, so it skips the darkest ends.
const GLOBE_RAMP = DIVERGING.slice(2, 14);

const YEARS_PER_SECOND = 8; // timeline speed at 1×
const FETCH_TIMEOUT_MS = 20000;
const MAX_ABS_ANOMALY = 15; // °C — anything larger is treated as invalid

/* ---------------- State ---------------- */

const state = {
    unit: "C",
    annual: [],            // [{ year, value }]
    annualByYear: new Map(),
    monthly: [],           // [{ year, month, x, value }]
    lowess: new Map(),     // year → smoothed value
    zonal: new Map(),      // year → row
    rate: [],              // [{ year, value }] °C per decade
    rateByYear: new Map(),
    firstYear: null,
    lastYear: null,        // last year with a complete annual mean
    partial: null,         // { year, months, mean } for an incomplete final year
    stripeMax: 1,
    globeMax: 3,
    monthlyMax: 1,
    range: { from: 1880, to: 2025 },
    selectedYear: null,
    showTrend: true,
    monthlyWindow: "10",
    reveal: null,          // fractional year the main line is drawn up to
    zonalError: null,
    lowessError: null,
};

const playback = {
    playing: false,
    pos: null,
    lastTs: null,
    speed: 1,
    frame: null,
};

const intro = { frame: null };

const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

/* ---------------- DOM ---------------- */

const $ = (id) => document.getElementById(id);

const el = {
    dataPill: $("data-pill"),
    dataPillText: $("data-pill-text"),
    unitButtons: document.querySelectorAll(".unit-button"),
    errorBanner: $("error-banner"),
    errorText: $("error-text"),
    retry: $("retry-button"),

    statLatest: $("stat-latest"),
    statLatestNote: $("stat-latest-note"),
    statChange: $("stat-change"),
    statChangeNote: $("stat-change-note"),
    statWarmest: $("stat-warmest"),
    statWarmestNote: $("stat-warmest-note"),
    statYears: $("stat-years"),
    statYearsNote: $("stat-years-note"),

    rangeSelect: $("range-select"),
    customRange: $("custom-range"),
    rangeFrom: $("range-from"),
    rangeTo: $("range-to"),
    rangeHint: $("range-hint"),
    mainYear: $("main-year"),
    mainValue: $("main-value"),
    mainUnit: $("main-unit"),
    trendToggle: $("trend-toggle"),

    play: $("play-button"),
    playLabel: $("play-label"),
    reset: $("reset-button"),
    speed: $("speed-select"),
    scrubber: $("scrubber"),

    dataTable: $("data-table"),
    dataTableBody: $("data-table-body"),

    globeYear: $("globe-year"),
    globeLoading: $("globe-loading"),
    colorbarUnit: $("colorbar-unit"),
    colorbarRamp: $("colorbar-ramp"),
    colorbarTicks: $("colorbar-ticks"),
    bandList: $("band-list"),

    monthlyWindow: $("monthly-window"),
    monthlyDate: $("monthly-date"),
    monthlyValue: $("monthly-value"),

    rateYear: $("rate-year"),
    rateValue: $("rate-value"),
    rateUnit: $("rate-unit"),

    hemiNh: $("hemi-nh"),
    hemiSh: $("hemi-sh"),
    hemiYear: $("hemi-year"),

    stripes: $("stripes"),
    stripesTooltip: $("stripes-tooltip"),
    stripesAxis: $("stripes-axis"),
    stripesSub: $("stripes-sub"),
    stripesLegendBar: $("stripes-legend-bar"),
    stripesMin: $("stripes-min"),
    stripesMax: $("stripes-max"),

    yearPrev: $("year-prev"),
    yearNext: $("year-next"),
    yearInput: $("year-input"),
    yearSlider: $("year-slider"),
    exHero: $("explorer-hero"),
    exYear: $("ex-year"),
    exValue: $("ex-value"),
    exText: $("ex-text"),
    exRank: $("ex-rank"),
    exPrev: $("ex-prev"),
    exDecade: $("ex-decade"),
    exEarly: $("ex-early"),
    exNh: $("ex-nh"),
    exSh: $("ex-sh"),
    exMonthsYear: $("ex-months-year"),
    monthBars: $("month-bars"),
};

function cssVar(name, fallback) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
}

const COLORS = {
    warm: cssVar("--warm", "#e76624"),
    cool: cssVar("--cool", "#2f9bd0"),
    nh: cssVar("--nh", "#d28e05"),
    sh: cssVar("--sh", "#9887ef"),
    trend: cssVar("--trend", "#f1f5fb"),
    panel: cssVar("--panel", "#0f1626"),
    grid: "rgba(148, 163, 188, 0.12)",
    zero: "rgba(241, 245, 251, 0.45)",
    axisText: "#94a3bc",
    baseline: "rgba(156, 198, 255, 0.07)",
    marker: "rgba(241, 245, 251, 0.5)",
};

/* =========================================================
   Formatting helpers
   ========================================================= */

const MINUS = "−";

function toUnit(celsiusDelta) {
    if (celsiusDelta == null) return null;
    return state.unit === "F" ? celsiusDelta * 1.8 : celsiusDelta;
}

function unitSymbol() {
    return state.unit === "F" ? "°F" : "°C";
}

function formatSigned(value, digits = 2) {
    if (value == null || !Number.isFinite(value)) return "—";
    const rounded = Number(value.toFixed(digits));
    const text = Math.abs(rounded).toFixed(digits);
    if (rounded > 0) return `+${text}`;
    if (rounded < 0) return `${MINUS}${text}`;
    return text;
}

/** Format a °C anomaly (or difference) in the active unit. */
function formatTemp(celsius, digits = 2) {
    if (celsius == null || !Number.isFinite(celsius)) return "No data";
    return `${formatSigned(toUnit(celsius), digits)} ${unitSymbol()}`;
}

function formatPlain(celsius, digits = 2) {
    return Math.abs(toUnit(celsius)).toFixed(digits);
}

function ordinal(n) {
    const mod100 = n % 100;
    if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
    switch (n % 10) {
        case 1: return `${n}st`;
        case 2: return `${n}nd`;
        case 3: return `${n}rd`;
        default: return `${n}th`;
    }
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function mean(values) {
    const valid = values.filter((v) => v != null && Number.isFinite(v));
    if (!valid.length) return null;
    return valid.reduce((sum, v) => sum + v, 0) / valid.length;
}

function hexToRgb(hex) {
    const clean = hex.replace("#", "");
    const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
    const n = parseInt(full, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgba(hex, alpha) {
    const [r, g, b] = hexToRgb(hex);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Map a value in [-max, +max] onto a colour ramp (linear RGB interpolation). */
function rampColor(value, max, ramp = DIVERGING) {
    if (value == null || !Number.isFinite(value)) return null;
    const t = (clamp(value / max, -1, 1) + 1) / 2;
    const pos = t * (ramp.length - 1);
    const i = Math.min(ramp.length - 2, Math.floor(pos));
    const f = pos - i;
    const a = hexToRgb(ramp[i]);
    const b = hexToRgb(ramp[i + 1]);
    const mix = a.map((c, k) => Math.round(c + (b[k] - c) * f));
    return `rgb(${mix[0]}, ${mix[1]}, ${mix[2]})`;
}

function rampGradient(direction, ramp = DIVERGING) {
    return `linear-gradient(${direction}, ${ramp.join(", ")})`;
}

/* =========================================================
   Data loading and parsing
   ========================================================= */

class DataFormatError extends Error {}

/**
 * Parse one numeric cell. GISTEMP marks missing values with "***";
 * anything that isn't a plain number is treated as missing.
 */
function parseNumber(raw) {
    if (raw == null) return null;
    const text = String(raw).trim().replace(/^"|"$/g, "");
    if (text === "" || /^\*+$/.test(text)) return null;
    if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(text)) return null;
    const n = Number(text);
    return Number.isFinite(n) ? n : null;
}

/**
 * Parse a GISTEMP CSV table. The files start with one or more title
 * lines, then a header row beginning with "Year". Rows whose year isn't
 * a 4-digit number are skipped; implausible values become missing.
 */
function parseGistempTable(text, requiredColumns = []) {
    if (typeof text !== "string" || !text.trim()) {
        throw new DataFormatError("The data file is empty.");
    }

    const lines = text.replace(/^﻿/, "").split(/\r?\n/);
    const headerIndex = lines.findIndex((line) => /^\s*"?Year"?\s*,/i.test(line));
    if (headerIndex === -1) {
        throw new DataFormatError("The data file has no header row starting with \"Year\". NASA may have changed its format.");
    }

    const headers = lines[headerIndex].split(",").map((h) => h.trim().replace(/^"|"$/g, ""));
    const missing = requiredColumns.filter((name) => !headers.includes(name));
    if (missing.length) {
        throw new DataFormatError(`The data file is missing expected columns: ${missing.join(", ")}.`);
    }

    const byYear = new Map();
    let skippedRows = 0;
    let invalidValues = 0;

    for (let i = headerIndex + 1; i < lines.length; i += 1) {
        const line = lines[i].trim();
        if (!line) continue;

        const cells = line.split(",");
        const yearText = cells[0].trim().replace(/^"|"$/g, "");
        if (!/^\d{4}$/.test(yearText)) {
            skippedRows += 1;
            continue;
        }

        const row = { year: Number(yearText) };
        headers.forEach((name, col) => {
            if (col === 0) return;
            const raw = cells[col];
            let value = parseNumber(raw);
            if (value != null && Math.abs(value) > MAX_ABS_ANOMALY) value = null;
            if (value == null && raw != null && raw.trim() !== "" && !/^\*+$/.test(raw.trim())) {
                invalidValues += 1;
            }
            row[name] = value;
        });
        byYear.set(row.year, row); // a repeated year replaces the earlier row
    }

    const rows = [...byYear.values()].sort((a, b) => a.year - b.year);
    if (!rows.length) {
        throw new DataFormatError("The data file contains no rows of yearly data.");
    }

    return { headers, rows, skippedRows, invalidValues };
}

async function fetchText(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
        const response = await fetch(url, { signal: controller.signal, cache: "no-cache" });
        if (!response.ok) {
            throw new Error(`The server answered ${response.status} for ${url}.`);
        }
        return await response.text();
    } catch (error) {
        if (error.name === "AbortError") {
            throw new Error(`Loading ${url} took too long and was stopped.`);
        }
        if (error instanceof TypeError) {
            if (window.location.protocol === "file:") {
                throw new Error("Browsers block data files on pages opened straight from disk. Open index.html with VS Code Live Server (or any local web server) instead.");
            }
            throw new Error(`Couldn't reach ${url}. Check your connection and that the data folder is present.`);
        }
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

/** Build the annual and monthly series from GLB.Ts+dSST.csv. */
function buildGlobal(table) {
    const annual = [];
    const monthly = [];
    let lastRow = null;

    for (const row of table.rows) {
        MONTHS.forEach((name, month) => {
            const value = row[name];
            if (value != null) {
                monthly.push({ year: row.year, month, x: row.year + month / 12, value });
            }
        });
        if (row["J-D"] != null) {
            annual.push({ year: row.year, value: row["J-D"] });
        }
        lastRow = row;
    }

    if (annual.length < 10) {
        throw new DataFormatError("The global data file contains too few complete years to plot.");
    }

    // A final year without an annual mean is still in progress.
    let partial = null;
    if (lastRow && lastRow["J-D"] == null) {
        const values = MONTHS.map((m) => lastRow[m]).filter((v) => v != null);
        if (values.length) {
            const lastMonth = MONTHS.reduce((acc, m, i) => (lastRow[m] != null ? i : acc), 0);
            partial = { year: lastRow.year, months: values.length, lastMonth, mean: mean(values) };
        }
    }

    return { annual, monthly, partial };
}

/** Rolling ordinary-least-squares slope over `window` years, in °C per decade. */
function computeRate(annual, window = 30) {
    const byYear = new Map(annual.map((d) => [d.year, d.value]));
    const out = [];
    const first = annual[0].year;
    const last = annual[annual.length - 1].year;

    for (let end = first + window - 1; end <= last; end += 1) {
        const xs = [];
        const ys = [];
        for (let y = end - window + 1; y <= end; y += 1) {
            if (byYear.has(y)) {
                xs.push(y);
                ys.push(byYear.get(y));
            }
        }
        if (xs.length < window * 0.8) continue; // too many gaps to trust

        const mx = mean(xs);
        const my = mean(ys);
        let num = 0;
        let den = 0;
        xs.forEach((x, i) => {
            num += (x - mx) * (ys[i] - my);
            den += (x - mx) ** 2;
        });
        out.push({ year: end, value: (num / den) * 10 });
    }
    return out;
}

async function loadData() {
    stopIntro();
    pause();
    setLoadingState(true);

    const [globalResult, zonalResult, lowessResult] = await Promise.allSettled([
        fetchText(DATA_FILES.global),
        fetchText(DATA_FILES.zonal),
        fetchText(DATA_FILES.lowess),
    ]);

    try {
        if (globalResult.status === "rejected") throw globalResult.reason;
        const globalTable = parseGistempTable(globalResult.value, ["Year", ...MONTHS, "J-D"]);
        const { annual, monthly, partial } = buildGlobal(globalTable);

        state.annual = annual;
        state.annualByYear = new Map(annual.map((d) => [d.year, d.value]));
        state.monthly = monthly;
        state.partial = partial;
        state.firstYear = annual[0].year;
        state.lastYear = annual[annual.length - 1].year;
        state.rate = computeRate(annual);
        state.rateByYear = new Map(state.rate.map((d) => [d.year, d.value]));
        state.stripeMax = Math.max(...annual.map((d) => Math.abs(d.value)));
        state.monthlyMax = Math.max(...monthly.map((d) => Math.abs(d.value)));

        if (globalTable.invalidValues) {
            console.warn(`GISTEMP global file: ${globalTable.invalidValues} invalid value(s) treated as missing.`);
        }
    } catch (error) {
        showFatalError(error);
        return;
    }

    // Optional datasets: the dashboard still works without them.
    state.zonal = new Map();
    state.zonalError = null;
    try {
        if (zonalResult.status === "rejected") throw zonalResult.reason;
        const zonalTable = parseGistempTable(zonalResult.value, ["Year", "NHem", "SHem", ...BANDS.map((b) => b.key)]);
        zonalTable.rows.forEach((row) => state.zonal.set(row.year, row));
        const bandValues = zonalTable.rows.flatMap((row) => BANDS.map((b) => row[b.key])).filter((v) => v != null);
        state.globeMax = Math.max(1, Math.ceil(Math.max(...bandValues.map(Math.abs)) * 2) / 2);
    } catch (error) {
        state.zonalError = error.message;
        console.warn("Zonal data unavailable:", error);
    }

    state.lowess = new Map();
    state.lowessError = null;
    try {
        if (lowessResult.status === "rejected") throw lowessResult.reason;
        const lowessTable = parseGistempTable(lowessResult.value, ["Year"]);
        const column = lowessTable.headers.find((h) => /^lowess/i.test(h));
        if (!column) throw new DataFormatError("No LOWESS column found in the smoothed data file.");
        lowessTable.rows.forEach((row) => {
            if (row[column] != null) state.lowess.set(row.year, row[column]);
        });
    } catch (error) {
        state.lowessError = error.message;
        console.warn("Smoothed trend unavailable:", error);
    }

    onDataReady();
}

function setLoadingState(isLoading) {
    document.body.classList.toggle("is-loading", isLoading);
    el.dataPill.classList.toggle("is-loading", isLoading);
    el.dataPill.classList.remove("is-ready", "is-error");
    if (isLoading) {
        el.dataPillText.textContent = "Loading NASA GISTEMP data…";
        el.errorBanner.hidden = true;
    }
    [el.play, el.reset, el.scrubber].forEach((control) => {
        control.disabled = isLoading;
    });
}

function showFatalError(error) {
    console.error(error);
    document.body.classList.remove("is-loading");
    el.dataPill.classList.remove("is-loading");
    el.dataPill.classList.add("is-error");
    el.dataPillText.textContent = "Data unavailable";
    el.errorText.textContent = error && error.message ? error.message : "An unknown error occurred.";
    el.errorBanner.hidden = false;
    [el.play, el.reset, el.scrubber].forEach((control) => {
        control.disabled = true;
    });
    document.querySelectorAll(".stat-value").forEach((node) => {
        node.classList.remove("is-loading");
        node.textContent = "—";
    });
}

/* =========================================================
   Time-series chart (canvas)
   ========================================================= */

function niceStep(span, count) {
    const raw = span / Math.max(1, count);
    const magnitude = 10 ** Math.floor(Math.log10(raw));
    const norm = raw / magnitude;
    const step = norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10;
    return step * magnitude;
}

function niceScale(min, max, count) {
    if (min === max) {
        min -= 0.5;
        max += 0.5;
    }
    const step = niceStep(max - min, count);
    const lo = Math.floor(min / step) * step;
    const hi = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step) {
        ticks.push(Math.round(v / step) * step);
    }
    return { min: lo, max: hi, step, ticks };
}

function yearStep(span, maxTicks) {
    const steps = [1, 2, 5, 10, 20, 25, 50, 100];
    return steps.find((s) => span / s <= maxTicks) || 100;
}

/**
 * Small canvas chart for time series with crosshair tooltips,
 * keyboard navigation and progressive reveal.
 *
 * spec = {
 *   xMin, xMax, yMin, yMax,
 *   layers: [{ type: "area" | "line" | "signed-line", points: [{x, y}], color, width, label, format }],
 *   revealX, markerX, baselineBand: [x0, x1], endDot,
 *   formatX(x) → title text, yDigits
 * }
 */
class TimeChart {
    constructor({ canvas, tooltip, onSelect }) {
        this.canvas = canvas;
        this.ctx = canvas.getContext("2d");
        this.tooltip = tooltip;
        this.onSelect = onSelect;
        this.spec = null;
        this.hoverX = null;
        this.size = { w: 0, h: 0, dpr: 1 };
        this.pad = { top: 14, right: 16, bottom: 26, left: 46 };

        canvas.addEventListener("pointermove", (e) => this.handlePointer(e));
        canvas.addEventListener("pointerdown", (e) => this.handlePointer(e));
        canvas.addEventListener("pointerleave", () => {
            if (document.activeElement !== canvas) this.setHover(null);
        });
        canvas.addEventListener("click", () => {
            if (this.hoverX != null && this.onSelect) this.onSelect(this.hoverX);
        });
        canvas.addEventListener("keydown", (e) => this.handleKey(e));
        canvas.addEventListener("focus", () => {
            if (this.hoverX == null && this.spec) {
                const xs = this.snapXs();
                const start = this.spec.markerX != null ? this.spec.markerX : xs[xs.length - 1];
                this.setHover(this.snap(start));
            }
        });
        canvas.addEventListener("blur", () => this.setHover(null));

        new ResizeObserver(() => this.resize()).observe(canvas);
    }

    resize() {
        const rect = this.canvas.getBoundingClientRect();
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        if (!rect.width || !rect.height) return;
        this.size = { w: rect.width, h: rect.height, dpr };
        this.canvas.width = Math.round(rect.width * dpr);
        this.canvas.height = Math.round(rect.height * dpr);
        this.draw();
    }

    clear() {
        this.spec = null;
        this.hoverX = null;
        this.draw();
        this.updateTooltip();
    }

    setSpec(spec) {
        this.spec = spec;
        spec.layers.forEach((layer) => {
            layer.index = new Map(layer.points.map((p) => [p.x, p.y]));
        });
        if (this.hoverX != null) {
            const xs = this.snapXs();
            this.hoverX = xs.length ? this.snap(this.hoverX) : null;
        }
        this.draw();
        this.updateTooltip();
    }

    /** x positions available for hover: the first layer's points inside the view. */
    snapXs() {
        if (!this.spec || !this.spec.layers.length) return [];
        const { xMin, xMax, revealX } = this.spec;
        const limit = revealX != null ? revealX : xMax;
        return this.spec.layers[0].points
            .filter((p) => p.y != null && p.x >= xMin && p.x <= limit)
            .map((p) => p.x);
    }

    snap(x) {
        const xs = this.snapXs();
        if (!xs.length) return null;
        let lo = 0;
        let hi = xs.length - 1;
        while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (xs[mid] < x) lo = mid;
            else hi = mid;
        }
        return Math.abs(xs[lo] - x) <= Math.abs(xs[hi] - x) ? xs[lo] : xs[hi];
    }

    plotBox() {
        const { w, h } = this.size;
        const { top, right, bottom, left } = this.pad;
        return { left, top, width: Math.max(10, w - left - right), height: Math.max(10, h - top - bottom) };
    }

    sx(x) {
        const box = this.plotBox();
        const { xMin, xMax } = this.spec;
        return box.left + ((x - xMin) / (xMax - xMin || 1)) * box.width;
    }

    sy(y) {
        const box = this.plotBox();
        const { min, max } = this.yScale;
        return box.top + ((max - y) / (max - min || 1)) * box.height;
    }

    handlePointer(event) {
        if (!this.spec) return;
        const rect = this.canvas.getBoundingClientRect();
        const box = this.plotBox();
        const px = event.clientX - rect.left;
        const ratio = clamp((px - box.left) / box.width, 0, 1);
        const x = this.spec.xMin + ratio * (this.spec.xMax - this.spec.xMin);
        this.setHover(this.snap(x));
    }

    handleKey(event) {
        const xs = this.snapXs();
        if (!xs.length) return;
        let index = this.hoverX == null ? xs.length - 1 : xs.indexOf(this.hoverX);
        if (index < 0) index = xs.length - 1;
        const big = Math.max(1, Math.round(xs.length / 10));

        switch (event.key) {
            case "ArrowLeft": index -= 1; break;
            case "ArrowRight": index += 1; break;
            case "PageDown": index -= big; break;
            case "PageUp": index += big; break;
            case "Home": index = 0; break;
            case "End": index = xs.length - 1; break;
            case "Enter":
            case " ":
                event.preventDefault();
                if (this.hoverX != null && this.onSelect) this.onSelect(this.hoverX);
                return;
            case "Escape":
                this.setHover(null);
                return;
            default:
                return;
        }
        event.preventDefault();
        this.setHover(xs[clamp(index, 0, xs.length - 1)]);
    }

    setHover(x) {
        if (x === this.hoverX) return;
        this.hoverX = x;
        this.draw();
        this.updateTooltip();
    }

    updateTooltip() {
        const tip = this.tooltip;
        if (!tip) return;
        if (this.hoverX == null || !this.spec || !this.size.w) {
            tip.hidden = true;
            return;
        }

        tip.replaceChildren();
        const title = document.createElement("div");
        title.className = "tooltip-title";
        title.textContent = this.spec.formatX(this.hoverX);
        tip.append(title);

        this.spec.layers.forEach((layer) => {
            const y = layer.index.get(this.hoverX);
            if (y == null) return;
            const row = document.createElement("div");
            row.className = "tooltip-row";
            const swatch = document.createElement("span");
            swatch.className = "swatch";
            swatch.style.background = layer.type === "line" ? layer.color : y >= 0 ? COLORS.warm : COLORS.cool;
            const label = document.createElement("span");
            label.textContent = layer.label;
            const value = document.createElement("strong");
            value.textContent = layer.format(y);
            row.append(swatch, label, value);
            tip.append(row);
        });

        tip.hidden = false;
        const x = this.sx(this.hoverX);
        const width = tip.offsetWidth;
        let left = x + 14;
        if (left + width > this.size.w - 4) left = x - width - 14;
        tip.style.left = `${Math.max(4, left)}px`;
        tip.style.top = `${this.pad.top}px`;
    }

    /** Points up to revealX, with an interpolated end point for smooth drawing. */
    visiblePoints(points) {
        const { xMin, xMax, revealX } = this.spec;
        const limit = revealX != null ? Math.min(revealX, xMax) : xMax;
        const out = [];
        for (let i = 0; i < points.length; i += 1) {
            const p = points[i];
            if (p.x < xMin) continue;
            if (p.x <= limit) {
                out.push(p);
                continue;
            }
            const prev = out[out.length - 1];
            if (prev && prev.y != null && p.y != null && limit > prev.x) {
                const f = (limit - prev.x) / (p.x - prev.x);
                out.push({ x: limit, y: prev.y + (p.y - prev.y) * f });
            }
            break;
        }
        return out;
    }

    /** Split points into runs without missing values. */
    runs(points) {
        const result = [];
        let current = [];
        points.forEach((p) => {
            if (p.y == null) {
                if (current.length) result.push(current);
                current = [];
            } else {
                current.push(p);
            }
        });
        if (current.length) result.push(current);
        return result;
    }

    tracePath(run, continuePath = false) {
        const { ctx } = this;
        run.forEach((p, i) => {
            const X = this.sx(p.x);
            const Y = this.sy(p.y);
            if (i === 0 && !continuePath) ctx.moveTo(X, Y);
            else ctx.lineTo(X, Y);
        });
    }

    /** Clip to above (sign > 0) or below (sign < 0) the zero line, inside the plot. */
    clipSign(sign) {
        const { ctx } = this;
        const box = this.plotBox();
        const zero = clamp(this.sy(0), box.top, box.top + box.height);
        ctx.beginPath();
        if (sign > 0) ctx.rect(box.left, box.top - 4, box.width, zero - box.top + 4);
        else ctx.rect(box.left, zero, box.width, box.top + box.height - zero + 4);
        ctx.clip();
    }

    draw() {
        const { ctx } = this;
        const { w, h, dpr } = this.size;
        if (!w) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        if (!this.spec) return;

        const spec = this.spec;
        const box = this.plotBox();
        this.yScale = niceScale(spec.yMin, spec.yMax, Math.max(3, Math.floor(box.height / 46)));
        const digits = this.yScale.step < 0.1 ? 2 : this.yScale.step < 1 ? 1 : 0;

        ctx.font = "11px 'Segoe UI', system-ui, sans-serif";
        ctx.textBaseline = "middle";

        // Baseline period shading
        if (spec.baselineBand) {
            const [b0, b1] = spec.baselineBand;
            const x0 = Math.max(box.left, this.sx(b0));
            const x1 = Math.min(box.left + box.width, this.sx(b1));
            if (x1 > x0) {
                ctx.fillStyle = COLORS.baseline;
                ctx.fillRect(x0, box.top, x1 - x0, box.height);
            }
        }

        // Horizontal grid + y labels
        ctx.textAlign = "right";
        this.yScale.ticks.forEach((tick) => {
            const Y = Math.round(this.sy(tick)) + 0.5;
            ctx.strokeStyle = tick === 0 ? COLORS.zero : COLORS.grid;
            ctx.lineWidth = 1;
            ctx.setLineDash(tick === 0 ? [] : [3, 4]);
            ctx.beginPath();
            ctx.moveTo(box.left, Y);
            ctx.lineTo(box.left + box.width, Y);
            ctx.stroke();
            ctx.fillStyle = COLORS.axisText;
            ctx.fillText(tick === 0 ? "0" : formatSigned(tick, digits), box.left - 8, Y);
        });
        ctx.setLineDash([]);

        // X ticks (years)
        const span = spec.xMax - spec.xMin;
        const step = yearStep(span, Math.max(2, Math.floor(box.width / 64)));
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.fillStyle = COLORS.axisText;
        for (let year = Math.ceil(spec.xMin / step) * step; year <= spec.xMax; year += step) {
            const X = this.sx(year);
            const label = String(year);
            const half = ctx.measureText(label).width / 2;
            ctx.fillText(label, clamp(X, box.left + half, box.left + box.width - half), box.top + box.height + 8);
        }

        // Data layers
        ctx.save();
        ctx.beginPath();
        ctx.rect(box.left, box.top - 6, box.width + 6, box.height + 12);
        ctx.clip();
        spec.layers.forEach((layer) => this.drawLayer(layer));
        ctx.restore();

        // End dot on the first layer
        if (spec.endDot && spec.layers.length) {
            const pts = this.visiblePoints(spec.layers[0].points).filter((p) => p.y != null);
            const last = pts[pts.length - 1];
            if (last) this.dot(this.sx(last.x), this.sy(last.y), 3.5, COLORS.trend);
        }

        // Selected-year marker
        if (spec.markerX != null && spec.markerX >= spec.xMin && spec.markerX <= spec.xMax && this.hoverX == null) {
            this.crosshair(spec.markerX, COLORS.marker, [2, 3]);
        }

        // Hover crosshair
        if (this.hoverX != null) {
            this.crosshair(this.hoverX, "rgba(241, 245, 251, 0.7)", []);
        }
    }

    crosshair(x, color, dash) {
        const { ctx } = this;
        const box = this.plotBox();
        const X = Math.round(this.sx(x)) + 0.5;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(X, box.top);
        ctx.lineTo(X, box.top + box.height);
        ctx.stroke();
        ctx.setLineDash([]);

        this.spec.layers.forEach((layer) => {
            const y = layer.index.get(x);
            if (y == null) return;
            const color2 = layer.type === "line" ? layer.color : y >= 0 ? COLORS.warm : COLORS.cool;
            this.dot(X, this.sy(y), 4.5, color2);
        });
    }

    dot(x, y, r, color) {
        const { ctx } = this;
        ctx.beginPath();
        ctx.arc(x, y, r + 2, 0, Math.PI * 2);
        ctx.fillStyle = COLORS.panel;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
    }

    drawLayer(layer) {
        const { ctx } = this;
        const runs = this.runs(this.visiblePoints(layer.points));
        if (!runs.length) return;
        const box = this.plotBox();
        const zero = clamp(this.sy(0), box.top, box.top + box.height);

        if (layer.type === "area") {
            // Fill between the line and zero: warm above, cool below.
            [1, -1].forEach((sign) => {
                ctx.save();
                this.clipSign(sign);
                const gradient = sign > 0
                    ? ctx.createLinearGradient(0, box.top, 0, zero)
                    : ctx.createLinearGradient(0, zero, 0, box.top + box.height);
                const color = sign > 0 ? COLORS.warm : COLORS.cool;
                gradient.addColorStop(0, rgba(color, sign > 0 ? 0.85 : 0.2));
                gradient.addColorStop(1, rgba(color, sign > 0 ? 0.2 : 0.85));
                ctx.fillStyle = gradient;
                runs.forEach((run) => {
                    ctx.beginPath();
                    ctx.moveTo(this.sx(run[0].x), this.sy(0));
                    this.tracePath(run, true);
                    ctx.lineTo(this.sx(run[run.length - 1].x), this.sy(0));
                    ctx.closePath();
                    ctx.fill();
                });
                ctx.restore();
            });
        }

        if (layer.type === "area" || layer.type === "signed-line") {
            [1, -1].forEach((sign) => {
                ctx.save();
                this.clipSign(sign);
                ctx.strokeStyle = sign > 0 ? COLORS.warm : COLORS.cool;
                ctx.lineWidth = layer.width || 1.5;
                ctx.lineJoin = "round";
                runs.forEach((run) => {
                    ctx.beginPath();
                    this.tracePath(run);
                    ctx.stroke();
                });
                ctx.restore();
            });
            return;
        }

        // Plain line
        ctx.strokeStyle = layer.color;
        ctx.lineWidth = layer.width || 2;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.setLineDash(layer.dash || []);
        runs.forEach((run) => {
            ctx.beginPath();
            this.tracePath(run);
            ctx.stroke();
        });
        ctx.setLineDash([]);
    }
}

/* =========================================================
   Globe: dots coloured by NASA zonal (latitude-band) anomaly
   ========================================================= */

class BandGlobe {
    constructor(canvas) {
        this.canvas = canvas;
        this.ctx = canvas.getContext("2d");
        this.rotation = -30;              // longitude at the centre, degrees
        this.tilt = (18 * Math.PI) / 180; // view from slightly north
        this.colors = new Array(BANDS.length).fill(null);
        this.size = { w: 0, dpr: 1 };
        this.visible = true;
        this.drag = null;
        this.lastTs = null;
        this.frame = null;
        this.dots = this.buildDots();

        new ResizeObserver(() => this.resize()).observe(canvas);
        new IntersectionObserver((entries) => {
            this.visible = entries[0].isIntersecting;
            this.updateLoop();
        }).observe(canvas);
        document.addEventListener("visibilitychange", () => this.updateLoop());
        prefersReducedMotion.addEventListener("change", () => this.updateLoop());

        canvas.addEventListener("pointerdown", (e) => {
            this.drag = { x: e.clientX, rotation: this.rotation };
            canvas.setPointerCapture(e.pointerId);
        });
        canvas.addEventListener("pointermove", (e) => {
            if (!this.drag) return;
            this.rotation = this.drag.rotation - (e.clientX - this.drag.x) * 0.5;
            this.draw();
        });
        const endDrag = () => {
            this.drag = null;
        };
        canvas.addEventListener("pointerup", endDrag);
        canvas.addEventListener("pointercancel", endDrag);
    }

    buildDots() {
        const dots = [];
        const step = 3;
        let ring = 0;
        for (let lat = -90 + step / 2; lat < 90; lat += step) {
            const phi = (lat * Math.PI) / 180;
            const count = Math.max(1, Math.round((360 / step) * Math.cos(phi)));
            const band = BANDS.findIndex((b) => lat >= b.min && lat <= b.max);
            for (let i = 0; i < count; i += 1) {
                const lon = (i + (ring % 2) * 0.5) * (360 / count);
                dots.push({ sinLat: Math.sin(phi), cosLat: Math.cos(phi), lon, band });
            }
            ring += 1;
        }
        return dots;
    }

    resize() {
        const rect = this.canvas.getBoundingClientRect();
        if (!rect.width) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        this.size = { w: rect.width, dpr };
        this.canvas.width = Math.round(rect.width * dpr);
        this.canvas.height = Math.round(rect.width * dpr);
        this.draw();
    }

    setColors(colors) {
        this.colors = colors;
        this.draw();
        this.updateLoop();
    }

    shouldAnimate() {
        return this.visible && !document.hidden && !prefersReducedMotion.matches;
    }

    updateLoop() {
        if (this.shouldAnimate() && this.frame == null) {
            this.lastTs = null;
            this.frame = requestAnimationFrame((ts) => this.tick(ts));
        }
    }

    tick(ts) {
        this.frame = null;
        if (!this.shouldAnimate()) return;
        // ~30 fps is plenty for a slow spin
        if (this.lastTs == null || ts - this.lastTs >= 33) {
            if (this.lastTs != null && !this.drag) {
                this.rotation += ((ts - this.lastTs) / 1000) * 6; // 6° per second
            }
            this.lastTs = ts;
            this.draw();
        }
        this.frame = requestAnimationFrame((t) => this.tick(t));
    }

    draw() {
        const { ctx } = this;
        const { w, dpr } = this.size;
        if (!w) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, w);

        const cx = w / 2;
        const cy = w / 2;
        const R = w * 0.44;

        // Atmosphere glow and sphere body
        const halo = ctx.createRadialGradient(cx, cy, R * 0.95, cx, cy, R * 1.12);
        halo.addColorStop(0, "rgba(95, 168, 255, 0.22)");
        halo.addColorStop(1, "rgba(95, 168, 255, 0)");
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(cx, cy, R * 1.12, 0, Math.PI * 2);
        ctx.fill();

        const body = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.1, cx, cy, R);
        body.addColorStop(0, "#1a2a4a");
        body.addColorStop(1, "#070c18");
        ctx.fillStyle = body;
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, Math.PI * 2);
        ctx.fill();

        const sinT = Math.sin(this.tilt);
        const cosT = Math.cos(this.tilt);
        const rot = (this.rotation * Math.PI) / 180;
        const dotR = R * 0.021;

        for (const dot of this.dots) {
            const dl = (dot.lon * Math.PI) / 180 - rot;
            const cosDl = Math.cos(dl);
            const depth = sinT * dot.sinLat + cosT * dot.cosLat * cosDl;
            if (depth <= 0.02) continue;
            const x = dot.cosLat * Math.sin(dl);
            const y = cosT * dot.sinLat - sinT * dot.cosLat * cosDl;
            ctx.globalAlpha = 0.25 + 0.75 * depth;
            ctx.fillStyle = this.colors[dot.band] || "#33405a";
            ctx.beginPath();
            ctx.arc(cx + R * x, cy - R * y, dotR * (0.5 + 0.5 * depth), 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.globalAlpha = 1;

        ctx.strokeStyle = "rgba(156, 198, 255, 0.25)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, Math.PI * 2);
        ctx.stroke();
    }
}

/* =========================================================
   Charts setup
   ========================================================= */

const charts = {};
let globe = null;

function initCharts() {
    charts.main = new TimeChart({
        canvas: $("main-chart"),
        tooltip: $("main-tooltip"),
        onSelect: (x) => {
            pause();
            selectYear(Math.round(x));
        },
    });
    charts.monthly = new TimeChart({
        canvas: $("monthly-chart"),
        tooltip: $("monthly-tooltip"),
        onSelect: (x) => {
            const year = Math.floor(x + 1e-6);
            if (state.annualByYear.has(year)) selectYear(year);
        },
    });
    charts.rate = new TimeChart({
        canvas: $("rate-chart"),
        tooltip: $("rate-tooltip"),
        onSelect: (x) => selectYear(Math.round(x)),
    });
    charts.hemi = new TimeChart({
        canvas: $("hemi-chart"),
        tooltip: $("hemi-tooltip"),
        onSelect: (x) => selectYear(Math.round(x)),
    });
    globe = new BandGlobe($("globe"));
}

function extent(values) {
    const valid = values.filter((v) => v != null && Number.isFinite(v));
    return valid.length ? [Math.min(...valid), Math.max(...valid)] : [0, 1];
}

function renderMainChart() {
    const { from, to } = state.range;
    const points = state.annual.map((d) => ({ x: d.year, y: toUnit(d.value) }));
    const layers = [{
        type: "area",
        points,
        label: "Anomaly",
        format: (y) => `${formatSigned(y)} ${unitSymbol()}`,
    }];

    const showTrend = state.showTrend && state.lowess.size > 0;
    if (showTrend) {
        layers.push({
            type: "line",
            points: [...state.lowess].map(([year, value]) => ({ x: year, y: toUnit(value) })),
            color: COLORS.trend,
            width: 2,
            label: "Smoothed trend",
            format: (y) => `${formatSigned(y)} ${unitSymbol()}`,
        });
    }

    const inRange = layers.flatMap((l) => l.points.filter((p) => p.x >= from && p.x <= to).map((p) => p.y));
    const [lo, hi] = extent([...inRange, 0]);

    charts.main.setSpec({
        xMin: from,
        xMax: to,
        yMin: lo,
        yMax: hi,
        layers,
        revealX: state.reveal,
        markerX: state.reveal == null ? state.selectedYear : null,
        baselineBand: [BASELINE.start - 0.5, BASELINE.end + 0.5],
        endDot: true,
        formatX: (x) => String(x),
    });

    renderMainReadout();
}

function renderMainReadout() {
    const year = state.selectedYear;
    const value = state.annualByYear.get(year);
    el.mainYear.textContent = year != null ? String(year) : "—";
    el.mainValue.textContent = formatTemp(value);
    el.mainValue.classList.toggle("is-warm", value != null && value > 0);
    el.mainValue.classList.toggle("is-cool", value != null && value < 0);
    el.mainUnit.textContent = `vs ${BASELINE.label} average`;
}

function renderMonthlyChart() {
    if (!state.monthly.length) return;
    const last = state.monthly[state.monthly.length - 1];
    const windowYears = state.monthlyWindow === "all" ? Infinity : Number(state.monthlyWindow);
    const xMax = last.x;
    const xMin = Math.max(state.monthly[0].x, windowYears === Infinity ? -Infinity : xMax - windowYears + 1 / 12);
    const points = state.monthly.map((d) => ({ x: d.x, y: toUnit(d.value) }));
    const [lo, hi] = extent([...points.filter((p) => p.x >= xMin).map((p) => p.y), 0]);

    charts.monthly.setSpec({
        xMin,
        xMax,
        yMin: lo,
        yMax: hi,
        layers: [{
            type: "area",
            points,
            width: 1.25,
            label: "Anomaly",
            format: (y) => `${formatSigned(y)} ${unitSymbol()}`,
        }],
        endDot: true,
        formatX: (x) => {
            const d = state.monthly.find((m) => m.x === x);
            return d ? `${MONTHS[d.month]} ${d.year}` : "";
        },
    });

    el.monthlyDate.textContent = `${MONTHS[last.month]} ${last.year}`;
    el.monthlyValue.textContent = formatTemp(last.value);
    el.monthlyValue.classList.toggle("is-warm", last.value > 0);
    el.monthlyValue.classList.toggle("is-cool", last.value < 0);
}

function renderRateChart() {
    if (!state.rate.length) return;
    const { from, to } = state.range;
    const points = state.rate.map((d) => ({ x: d.year, y: toUnit(d.value) }));
    const [lo, hi] = extent([...points.filter((p) => p.x >= from && p.x <= to).map((p) => p.y), 0]);

    charts.rate.setSpec({
        xMin: from,
        xMax: to,
        yMin: lo,
        yMax: hi,
        layers: [{
            type: "signed-line",
            points,
            width: 2,
            label: "Warming rate",
            format: (y) => `${formatSigned(y, 3)} ${unitSymbol()}/decade`,
        }],
        markerX: state.selectedYear,
        endDot: true,
        formatX: (x) => `${x - 29}–${x}`,
    });

    const year = state.selectedYear;
    const value = state.rateByYear.get(year);
    const firstRate = state.rate[0].year;
    el.rateYear.textContent = year != null ? `${year - 29}–${year}` : "—";
    el.rateValue.textContent = value != null ? formatTemp(value, 2) : `From ${firstRate}`;
    el.rateValue.classList.toggle("is-warm", value != null && value > 0);
    el.rateValue.classList.toggle("is-cool", value != null && value < 0);
    el.rateUnit.textContent = value != null ? "per decade · 30-year trend" : "needs 30 years of data";
}

function renderHemiChart() {
    const panel = $("hemi-chart").closest(".panel");
    showPanelError(panel, state.zonalError);
    if (!state.zonal.size) {
        charts.hemi.clear();
        el.hemiNh.textContent = "No data";
        el.hemiSh.textContent = "No data";
        el.hemiYear.textContent = "Hemisphere data unavailable";
        return;
    }

    const { from, to } = state.range;
    const rows = [...state.zonal.values()];
    const nh = rows.map((r) => ({ x: r.year, y: toUnit(r.NHem) }));
    const sh = rows.map((r) => ({ x: r.year, y: toUnit(r.SHem) }));
    const inRange = [...nh, ...sh].filter((p) => p.x >= from && p.x <= to).map((p) => p.y);
    const [lo, hi] = extent([...inRange, 0]);
    const fmt = (y) => `${formatSigned(y)} ${unitSymbol()}`;

    charts.hemi.setSpec({
        xMin: from,
        xMax: to,
        yMin: lo,
        yMax: hi,
        layers: [
            { type: "line", points: nh, color: COLORS.nh, width: 2, label: "North", format: fmt },
            { type: "line", points: sh, color: COLORS.sh, width: 2, label: "South", format: fmt },
        ],
        markerX: state.selectedYear,
        formatX: (x) => String(x),
    });

    const row = state.zonal.get(state.selectedYear);
    el.hemiNh.textContent = formatTemp(row ? row.NHem : null);
    el.hemiSh.textContent = formatTemp(row ? row.SHem : null);
    el.hemiYear.textContent = `${state.selectedYear} · vs ${BASELINE.label} average`;
}

function showPanelError(panel, message) {
    let note = panel.querySelector(".panel-error");
    if (!message) {
        if (note) note.remove();
        return;
    }
    if (!note) {
        note = document.createElement("p");
        note.className = "panel-error";
        note.setAttribute("role", "status");
        panel.append(note);
    }
    note.textContent = `This view is unavailable: ${message}`;
}

/* ---------------- Globe panel ---------------- */

function renderGlobe() {
    const panel = $("globe").closest(".panel");
    showPanelError(panel, state.zonalError);

    const row = state.zonal.get(state.selectedYear);
    const colors = BANDS.map((band) => (row ? rampColor(row[band.key], state.globeMax, GLOBE_RAMP) : null));
    globe.setColors(colors);

    if (el.globeYear.value !== String(state.selectedYear)) {
        el.globeYear.value = String(state.selectedYear);
    }

    // Accessible band list
    el.bandList.replaceChildren();
    BANDS.forEach((band, i) => {
        const value = row ? row[band.key] : null;
        const li = document.createElement("li");
        const dot = document.createElement("span");
        dot.className = "band-dot";
        dot.style.background = colors[i] || "#33405a";
        const label = document.createElement("span");
        label.textContent = band.label;
        const strong = document.createElement("strong");
        strong.textContent = formatTemp(value);
        li.append(dot, label, strong);
        el.bandList.append(li);
    });
}

function renderColorbar() {
    el.colorbarUnit.textContent = unitSymbol();
    el.colorbarRamp.style.background = rampGradient("to top", GLOBE_RAMP);
    el.colorbarTicks.replaceChildren();
    const max = state.globeMax;
    [max, max / 2, 0, -max / 2, -max].forEach((v) => {
        const li = document.createElement("li");
        li.textContent = v === 0 ? "0" : formatSigned(toUnit(v), 1);
        el.colorbarTicks.append(li);
    });
}

/* ---------------- Warming stripes ---------------- */

function buildStripes() {
    el.stripes.replaceChildren();
    const fragment = document.createDocumentFragment();
    state.annual.forEach((d) => {
        const stripe = document.createElement("button");
        stripe.type = "button";
        stripe.className = "stripe";
        stripe.dataset.year = String(d.year);
        stripe.tabIndex = -1;
        stripe.style.background = rampColor(d.value, state.stripeMax);
        fragment.append(stripe);
    });
    el.stripes.append(fragment);

    // Axis labels
    el.stripesAxis.replaceChildren();
    const n = state.annual.length;
    const labelYears = new Set([state.firstYear, state.lastYear]);
    for (let y = Math.ceil(state.firstYear / 20) * 20; y < state.lastYear - 8; y += 20) {
        if (y - state.firstYear > 8) labelYears.add(y);
    }
    state.annual.forEach((d, i) => {
        if (!labelYears.has(d.year)) return;
        const span = document.createElement("span");
        span.textContent = String(d.year);
        span.style.left = `${((i + 0.5) / n) * 100}%`;
        if (d.year === state.firstYear) span.style.transform = "none";
        if (d.year === state.lastYear) span.style.transform = "translateX(-100%)";
        el.stripesAxis.append(span);
    });

    el.stripesLegendBar.style.background = rampGradient("to right");
    el.stripesSub.textContent = `One stripe per year, ${state.firstYear}–${state.lastYear}`;
}

function renderStripeLabels() {
    el.stripes.querySelectorAll(".stripe").forEach((stripe) => {
        const year = Number(stripe.dataset.year);
        stripe.setAttribute("aria-label", `${year}: ${formatTemp(state.annualByYear.get(year))}`);
    });
    el.stripesMin.textContent = `${formatSigned(toUnit(-state.stripeMax))} ${unitSymbol()}`;
    el.stripesMax.textContent = `${formatSigned(toUnit(state.stripeMax))} ${unitSymbol()}`;
}

function updateStripeSelection() {
    const revealYear = state.reveal != null ? Math.floor(state.reveal) : null;
    el.stripes.querySelectorAll(".stripe").forEach((stripe) => {
        const year = Number(stripe.dataset.year);
        const selected = year === state.selectedYear;
        stripe.classList.toggle("is-selected", selected);
        stripe.classList.toggle("is-future", revealYear != null && year > revealYear);
        stripe.tabIndex = selected ? 0 : -1;
        stripe.setAttribute("aria-pressed", String(selected));
    });
}

function showStripeTooltip(stripe) {
    const year = Number(stripe.dataset.year);
    const value = state.annualByYear.get(year);
    const tip = el.stripesTooltip;
    tip.replaceChildren();
    const title = document.createElement("div");
    title.className = "tooltip-title";
    title.textContent = String(year);
    const row = document.createElement("div");
    row.className = "tooltip-row";
    const swatch = document.createElement("span");
    swatch.className = "swatch";
    swatch.style.background = stripe.style.background;
    const label = document.createElement("span");
    label.textContent = "Anomaly";
    const strong = document.createElement("strong");
    strong.textContent = formatTemp(value);
    row.append(swatch, label, strong);
    tip.append(title, row);
    tip.hidden = false;

    const wrap = el.stripes.getBoundingClientRect();
    const rect = stripe.getBoundingClientRect();
    const center = rect.left - wrap.left + rect.width / 2;
    const width = tip.offsetWidth;
    tip.style.left = `${clamp(center - width / 2, 0, wrap.width - width)}px`;
    tip.style.top = "8px";
}

/* ---------------- Year explorer ---------------- */

function selectYear(year) {
    if (!state.annual.length || year == null || Number.isNaN(year)) return;
    const clamped = clamp(Math.round(year), state.firstYear, state.lastYear);
    state.selectedYear = clamped;

    el.yearSlider.value = String(clamped);
    if (document.activeElement !== el.yearInput) el.yearInput.value = String(clamped);
    el.yearPrev.disabled = clamped <= state.firstYear;
    el.yearNext.disabled = clamped >= state.lastYear;

    renderMainChart();
    renderRateChart();
    renderHemiChart();
    renderGlobe();
    updateStripeSelection();
    renderExplorer();
}

function renderExplorer() {
    const year = state.selectedYear;
    const value = state.annualByYear.get(year);
    el.exYear.textContent = String(year);
    el.exMonthsYear.textContent = String(year);

    if (value == null) {
        el.exValue.textContent = "No data";
        el.exText.textContent = "NASA's file has no annual mean for this year.";
        ["exRank", "exPrev", "exDecade", "exEarly", "exNh", "exSh"].forEach((key) => {
            el[key].textContent = "—";
        });
        renderMonthBars(year);
        return;
    }

    el.exValue.textContent = formatTemp(value);
    el.exHero.style.setProperty("--hero", value >= 0 ? COLORS.warm : COLORS.cool);

    // Rank among all years
    const sorted = [...state.annual].sort((a, b) => b.value - a.value);
    const rank = sorted.findIndex((d) => d.year === year) + 1;
    const n = sorted.length;
    el.exRank.textContent = rank <= n / 2
        ? `${ordinal(rank)} warmest of ${n}`
        : `${ordinal(n - rank + 1)} coolest of ${n}`;

    const warmerThan = state.annual.filter((d) => d.value < value).length;
    const pct = Math.round((warmerThan / (n - 1)) * 100);
    const direction = value > 0 ? "warmer" : value < 0 ? "cooler" : "the same as";
    let text = value === 0
        ? `Exactly at the ${BASELINE.label} average.`
        : `${formatPlain(value)} ${unitSymbol()} ${direction} than the ${BASELINE.label} average.`;
    text += ` Warmer than ${pct}% of the other years since ${state.firstYear}.`;
    if (year >= BASELINE.start && year <= BASELINE.end) text += " This year is part of the baseline period.";
    el.exText.textContent = text;

    const prev = state.annualByYear.get(year - 1);
    el.exPrev.textContent = prev != null ? `${formatTemp(value - prev)} vs ${year - 1}` : "—";

    const decadeStart = Math.floor(year / 10) * 10;
    const decadeValues = state.annual.filter((d) => d.year >= decadeStart && d.year < decadeStart + 10);
    const decadeMean = mean(decadeValues.map((d) => d.value));
    const decadeEnd = decadeValues[decadeValues.length - 1].year;
    el.exDecade.textContent = `${formatTemp(decadeMean)} (${decadeStart}s${decadeEnd < decadeStart + 9 ? ` to ${decadeEnd}` : ""})`;

    const earlyMean = mean(state.annual.filter((d) => d.year >= 1880 && d.year <= 1899).map((d) => d.value));
    el.exEarly.textContent = earlyMean != null ? formatTemp(value - earlyMean) : "—";

    const zonalRow = state.zonal.get(year);
    el.exNh.textContent = zonalRow ? formatTemp(zonalRow.NHem) : "—";
    el.exSh.textContent = zonalRow ? formatTemp(zonalRow.SHem) : "—";

    renderMonthBars(year);
}

function renderMonthBars(year) {
    el.monthBars.replaceChildren();
    const months = new Map(state.monthly.filter((d) => d.year === year).map((d) => [d.month, d.value]));
    MONTHS.forEach((name, i) => {
        const value = months.has(i) ? months.get(i) : null;
        const item = document.createElement("div");
        item.className = "month";
        item.setAttribute("role", "listitem");
        item.setAttribute("aria-label", `${name} ${year}: ${formatTemp(value)}`);
        item.title = `${name} ${year}: ${formatTemp(value)}`;

        const up = document.createElement("div");
        up.className = "month-up";
        const down = document.createElement("div");
        down.className = "month-down";
        if (value == null) {
            item.classList.add("is-missing");
        } else {
            const bar = document.createElement("div");
            bar.className = "month-bar";
            bar.style.height = `${Math.max(2, (Math.abs(value) / state.monthlyMax) * 100)}%`;
            (value >= 0 ? up : down).append(bar);
        }
        const label = document.createElement("span");
        label.className = "month-label";
        label.textContent = name;
        item.append(up, down, label);
        el.monthBars.append(item);
    });
}

/* ---------------- Stats, header, table ---------------- */

function setStat(node, text) {
    node.classList.remove("is-loading");
    node.textContent = text;
}

function renderStats() {
    const first = state.annual[0];
    const last = state.annual[state.annual.length - 1];
    const warmest = state.annual.reduce((best, d) => (d.value > best.value ? d : best), first);

    setStat(el.statLatest, formatTemp(last.value));
    el.statLatestNote.textContent = `${last.year} annual mean · vs ${BASELINE.label}`;

    setStat(el.statChange, formatTemp(last.value - first.value));
    const l0 = state.lowess.get(first.year);
    const l1 = state.lowess.get(last.year);
    el.statChangeNote.textContent = l0 != null && l1 != null
        ? `${first.year} → ${last.year} · smoothed trend ${formatTemp(l1 - l0)}`
        : `${first.year} → ${last.year} annual means`;

    setStat(el.statWarmest, String(warmest.year));
    el.statWarmestNote.textContent = `${formatTemp(warmest.value)} above the ${BASELINE.label} average`;

    setStat(el.statYears, String(state.annual.length));
    let note = `${first.year}–${last.year} complete years`;
    if (state.partial) {
        note += ` · ${state.partial.year} in progress (Jan–${MONTHS[state.partial.lastMonth]})`;
    }
    el.statYearsNote.textContent = note;
}

function renderHeader() {
    const lastMonth = state.monthly[state.monthly.length - 1];
    el.dataPill.classList.remove("is-loading", "is-error");
    el.dataPill.classList.add("is-ready");
    el.dataPillText.textContent = `NASA GISTEMP v4 · latest data ${MONTHS[lastMonth.month]} ${lastMonth.year}`;
    el.dataPill.title = `Baseline ${BASELINE.label}. Snapshot of NASA files dated ${SNAPSHOT_DATE}.`;
}

function renderDataTable() {
    if (!el.dataTable.open) return;
    el.dataTable.querySelector("caption").textContent =
        `Annual global land–ocean temperature anomaly (${unitSymbol()}, vs ${BASELINE.label})`;
    const fragment = document.createDocumentFragment();
    [...state.annual].reverse().forEach((d) => {
        const tr = document.createElement("tr");
        const th = document.createElement("th");
        th.scope = "row";
        th.textContent = String(d.year);
        const td1 = document.createElement("td");
        td1.textContent = formatTemp(d.value);
        const td2 = document.createElement("td");
        const trend = state.lowess.get(d.year);
        td2.textContent = trend != null ? formatTemp(trend) : "—";
        tr.append(th, td1, td2);
        fragment.append(tr);
    });
    el.dataTableBody.replaceChildren(fragment);
}

/* ---------------- Range controls ---------------- */

function fillYearSelect(select, years, selected) {
    select.replaceChildren();
    years.forEach((year) => {
        const option = document.createElement("option");
        option.value = String(year);
        option.textContent = String(year);
        select.append(option);
    });
    select.value = String(selected);
}

function applyRangePreset() {
    const value = el.rangeSelect.value;
    el.customRange.hidden = value !== "custom";
    el.rangeHint.textContent = "";
    if (value === "custom") {
        el.rangeFrom.value = String(state.range.from);
        el.rangeTo.value = String(state.range.to);
        el.rangeFrom.focus();
        return;
    }
    setRange(Math.max(state.firstYear, Number(value)), state.lastYear);
}

function applyCustomRange(changed) {
    let from = Number(el.rangeFrom.value);
    let to = Number(el.rangeTo.value);
    const MIN_SPAN = 5;
    el.rangeHint.textContent = "";

    if (to - from < MIN_SPAN) {
        if (changed === "from") to = Math.min(state.lastYear, from + MIN_SPAN);
        else from = Math.max(state.firstYear, to - MIN_SPAN);
        if (to - from < MIN_SPAN) {
            from = state.lastYear - MIN_SPAN;
            to = state.lastYear;
        }
        el.rangeFrom.value = String(from);
        el.rangeTo.value = String(to);
        el.rangeHint.textContent = `A range needs at least ${MIN_SPAN} years, so it was adjusted to ${from}–${to}.`;
    }
    setRange(from, to);
}

function setRange(from, to) {
    stopIntro();
    pause();
    state.range = { from, to };
    state.reveal = null;
    playback.pos = null;
    el.scrubber.min = String(from);
    el.scrubber.max = String(to);
    el.scrubber.value = String(to);
    renderMainChart();
    renderRateChart();
    renderHemiChart();
    updateStripeSelection();
}

/* =========================================================
   Timeline playback
   ========================================================= */

function play() {
    if (!state.annual.length) return;
    stopIntro();
    const { from, to } = state.range;
    if (playback.pos == null || playback.pos >= to) playback.pos = from;
    playback.playing = true;
    playback.lastTs = null;
    updatePlayButton();
    playback.frame = requestAnimationFrame(stepPlayback);
}

function pause() {
    if (playback.frame != null) cancelAnimationFrame(playback.frame);
    playback.frame = null;
    if (!playback.playing) return;
    playback.playing = false;
    updatePlayButton();
}

function resetPlayback() {
    pause();
    stopIntro();
    playback.pos = null;
    state.reveal = null;
    el.scrubber.value = String(state.range.to);
    selectYear(state.range.to);
}

function stepPlayback(ts) {
    playback.frame = null;
    if (!playback.playing) return;
    const { to } = state.range;

    if (playback.lastTs != null) {
        const dt = Math.min(0.1, (ts - playback.lastTs) / 1000);
        playback.pos += dt * YEARS_PER_SECOND * playback.speed;
    }
    playback.lastTs = ts;

    if (playback.pos >= to) {
        playback.pos = to;
        state.reveal = null;
        playback.playing = false;
        updatePlayButton();
        el.scrubber.value = String(to);
        selectYear(to);
        return;
    }

    state.reveal = playback.pos;
    const year = Math.floor(playback.pos);
    el.scrubber.value = String(year);
    if (year !== state.selectedYear) {
        selectYear(year);
    } else {
        renderMainChart();
    }
    playback.frame = requestAnimationFrame(stepPlayback);
}

function scrubTo(value) {
    pause();
    stopIntro();
    const { to } = state.range;
    playback.pos = value;
    state.reveal = value >= to ? null : value + 0.001;
    selectYear(value);
}

function updatePlayButton() {
    el.play.classList.toggle("is-playing", playback.playing);
    el.play.setAttribute("aria-pressed", String(playback.playing));
    el.playLabel.textContent = playback.playing ? "Pause" : "Play";
}

/** Draw the line progressively once, on first load. */
function startIntro() {
    if (prefersReducedMotion.matches) return;
    const { from, to } = state.range;
    const duration = 1800;
    let start = null;

    const frame = (ts) => {
        if (start == null) start = ts;
        const t = Math.min(1, (ts - start) / duration);
        const eased = 1 - (1 - t) ** 3;
        state.reveal = t < 1 ? from + (to - from) * eased : null;
        renderMainChart();
        intro.frame = t < 1 ? requestAnimationFrame(frame) : null;
    };
    intro.frame = requestAnimationFrame(frame);
}

function stopIntro() {
    if (intro.frame == null) return;
    cancelAnimationFrame(intro.frame);
    intro.frame = null;
    state.reveal = null;
}

/* =========================================================
   Rendering everything
   ========================================================= */

function renderAll() {
    renderStats();
    renderMainChart();
    renderMonthlyChart();
    renderRateChart();
    renderHemiChart();
    renderGlobe();
    renderColorbar();
    renderStripeLabels();
    updateStripeSelection();
    renderExplorer();
    renderDataTable();
}

function onDataReady() {
    setLoadingState(false);
    renderHeader();

    const years = state.annual.map((d) => d.year);
    fillYearSelect(el.rangeFrom, years, state.firstYear);
    fillYearSelect(el.rangeTo, years, state.lastYear);
    fillYearSelect(el.globeYear, [...years].reverse(), state.lastYear);

    [el.yearSlider, el.yearInput].forEach((input) => {
        input.min = String(state.firstYear);
        input.max = String(state.lastYear);
    });

    // The trend toggle depends on the optional smoothed series.
    const trendLabel = el.trendToggle.closest("label");
    if (state.lowessError) {
        el.trendToggle.checked = false;
        el.trendToggle.disabled = true;
        trendLabel.title = "NASA's smoothed series could not be loaded.";
        state.showTrend = false;
    } else if (el.trendToggle.disabled) {
        el.trendToggle.disabled = false;
        el.trendToggle.checked = true;
        trendLabel.removeAttribute("title");
        state.showTrend = true;
    }

    const preset = el.rangeSelect.value;
    if (preset === "custom") {
        state.range = { from: state.firstYear, to: state.lastYear };
        el.rangeSelect.value = String(state.firstYear);
        el.customRange.hidden = true;
    } else {
        state.range = { from: Math.max(state.firstYear, Number(preset)), to: state.lastYear };
    }
    el.scrubber.min = String(state.range.from);
    el.scrubber.max = String(state.range.to);
    el.scrubber.value = String(state.range.to);
    state.selectedYear = state.lastYear;

    buildStripes();
    selectYear(state.lastYear);
    renderAll();
    startIntro();
}

/* =========================================================
   Event listeners
   ========================================================= */

function bindEvents() {
    el.retry.addEventListener("click", loadData);

    el.unitButtons.forEach((button) => {
        button.addEventListener("click", () => {
            state.unit = button.dataset.unit;
            el.unitButtons.forEach((b) => {
                const active = b === button;
                b.classList.toggle("is-active", active);
                b.setAttribute("aria-pressed", String(active));
            });
            if (state.annual.length) renderAll();
        });
    });

    el.rangeSelect.addEventListener("change", () => {
        if (state.annual.length) applyRangePreset();
    });
    el.rangeFrom.addEventListener("change", () => applyCustomRange("from"));
    el.rangeTo.addEventListener("change", () => applyCustomRange("to"));

    el.trendToggle.addEventListener("change", () => {
        state.showTrend = el.trendToggle.checked;
        renderMainChart();
    });

    el.play.addEventListener("click", () => {
        if (playback.playing) pause();
        else play();
    });
    el.reset.addEventListener("click", resetPlayback);
    el.speed.addEventListener("change", () => {
        playback.speed = Number(el.speed.value) || 1;
    });
    el.scrubber.addEventListener("input", () => scrubTo(Number(el.scrubber.value)));

    el.monthlyWindow.addEventListener("change", () => {
        state.monthlyWindow = el.monthlyWindow.value;
        renderMonthlyChart();
    });

    el.globeYear.addEventListener("change", () => {
        pause();
        selectYear(Number(el.globeYear.value));
    });

    // Year explorer
    el.yearSlider.addEventListener("input", () => {
        pause();
        selectYear(Number(el.yearSlider.value));
    });
    el.yearInput.addEventListener("change", () => {
        const raw = el.yearInput.value.trim();
        const year = Number(raw);
        pause();
        if (raw !== "" && Number.isInteger(year)) selectYear(year);
        el.yearInput.value = String(state.selectedYear);
    });
    el.yearInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") el.yearInput.dispatchEvent(new Event("change"));
    });
    el.yearPrev.addEventListener("click", () => {
        pause();
        selectYear(state.selectedYear - 1);
    });
    el.yearNext.addEventListener("click", () => {
        pause();
        selectYear(state.selectedYear + 1);
    });

    // Stripes: hover tooltip, click to select, roving arrow-key focus
    el.stripes.addEventListener("pointerover", (e) => {
        const stripe = e.target.closest(".stripe");
        if (stripe) showStripeTooltip(stripe);
    });
    el.stripes.addEventListener("pointerleave", () => {
        el.stripesTooltip.hidden = true;
    });
    el.stripes.addEventListener("focusin", (e) => {
        const stripe = e.target.closest(".stripe");
        if (stripe) showStripeTooltip(stripe);
    });
    el.stripes.addEventListener("focusout", () => {
        el.stripesTooltip.hidden = true;
    });
    el.stripes.addEventListener("click", (e) => {
        const stripe = e.target.closest(".stripe");
        if (!stripe) return;
        pause();
        selectYear(Number(stripe.dataset.year));
    });
    el.stripes.addEventListener("keydown", (e) => {
        const steps = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity };
        if (!(e.key in steps)) return;
        e.preventDefault();
        pause();
        const target = Number.isFinite(steps[e.key])
            ? state.selectedYear + steps[e.key]
            : steps[e.key] < 0 ? state.firstYear : state.lastYear;
        selectYear(target);
        const stripe = el.stripes.querySelector(`.stripe[data-year="${state.selectedYear}"]`);
        if (stripe) stripe.focus();
    });

    el.dataTable.addEventListener("toggle", renderDataTable);

    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && playback.playing) pause();
    });
}

/* ---------------- Start ---------------- */

initCharts();
bindEvents();
loadData();
