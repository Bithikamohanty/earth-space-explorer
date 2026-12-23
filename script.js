/* =========================================================
   Earth & Space Explorer: portfolio homepage
   Small, dependency-free enhancements: navigation, scroll
   motion, a quiet starfield and image fallbacks.
   The four projects are separate sites and are only linked to.
   ========================================================= */

"use strict";

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

/* ---------------- Footer year ---------------- */

function setYear() {
    const year = document.getElementById("year");
    if (year) year.textContent = String(new Date().getFullYear());
}

/* ---------------- Header & navigation ---------------- */

function initNavigation() {
    const header = document.getElementById("site-header");
    const toggle = document.getElementById("nav-toggle");
    const menu = document.getElementById("nav-menu");
    const links = [...document.querySelectorAll(".nav-link")];

    const isOpen = () => menu.classList.contains("is-open");
    const setOpen = (open) => {
        menu.classList.toggle("is-open", open);
        toggle.setAttribute("aria-expanded", String(open));
        if (open) header.classList.remove("is-hidden");
    };

    toggle.addEventListener("click", () => setOpen(!isOpen()));
    menu.addEventListener("click", (event) => {
        if (event.target.closest("a")) setOpen(false);
    });
    document.addEventListener("click", (event) => {
        if (isOpen() && !menu.contains(event.target) && !toggle.contains(event.target)) setOpen(false);
    });
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && isOpen()) {
            setOpen(false);
            toggle.focus();
        }
    });
    window.matchMedia("(min-width: 861px)").addEventListener("change", (event) => {
        if (event.matches) setOpen(false);
    });

    // Keep the header visible while keyboard focus is inside it.
    header.addEventListener("focusin", () => header.classList.remove("is-hidden"));

    // Highlight the section currently in view.
    const sections = links.map((link) => document.getElementById(link.dataset.section)).filter(Boolean);
    const setActive = (id) => {
        links.forEach((link) => {
            const active = link.dataset.section === id;
            link.classList.toggle("is-active", active);
            if (active) link.setAttribute("aria-current", "location");
            else link.removeAttribute("aria-current");
        });
    };
    const observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
            if (entry.isIntersecting) setActive(entry.target.id);
        });
        if (window.scrollY < window.innerHeight * 0.5) setActive(null);
    }, { rootMargin: "-45% 0px -50% 0px" });
    sections.forEach((section) => observer.observe(section));

    return {
        header,
        isOpen,
    };
}

/* ---------------- Scroll-driven motion ---------------- */

/**
 * One rAF-throttled scroll handler drives everything that follows the
 * scroll position: the header state, the hero parallax and the photo band.
 * Only transforms and opacity change, so the browser can composite them.
 */
function initScrollMotion(nav) {
    const { header, isOpen } = nav;
    const earth = document.getElementById("hero-earth-wrap");
    const content = document.getElementById("hero-content");
    const band = document.getElementById("band");
    const bandMedia = band ? band.querySelector(".band-media") : null;

    let lastY = window.scrollY;
    let ticking = false;

    const update = () => {
        ticking = false;
        const y = window.scrollY;
        const vh = window.innerHeight;

        // Header: glass once scrolled; slides away on the way down, returns on the way up.
        header.classList.toggle("is-scrolled", y > 24);
        const goingDown = y > lastY + 4;
        const goingUp = y < lastY - 4;
        if (!isOpen() && !header.contains(document.activeElement)) {
            if (goingDown && y > vh * 0.6) header.classList.add("is-hidden");
            else if (goingUp || y < vh * 0.6) header.classList.remove("is-hidden");
        }
        if (goingDown || goingUp) lastY = y;

        if (reducedMotion.matches) return;

        // Hero: the Earth drifts slower than the page, the text lifts and fades.
        if (y < vh * 1.2) {
            if (earth) earth.style.transform = `translate3d(0, ${(y * 0.22).toFixed(1)}px, 0)`;
            if (content) {
                const p = Math.min(y / (vh * 0.7), 1);
                content.style.transform = `translate3d(0, ${(y * -0.08).toFixed(1)}px, 0)`;
                content.style.opacity = String(1 - p * 0.85);
            }
        }

        // Photo band: the picture moves a little slower than its frame.
        if (band && bandMedia) {
            const rect = band.getBoundingClientRect();
            if (rect.bottom > 0 && rect.top < vh) {
                const progress = (vh - rect.top) / (vh + rect.height); // 0 → 1 while on screen
                bandMedia.style.transform = `translate3d(0, ${((progress - 0.5) * -18).toFixed(2)}%, 0)`;
            }
        }
    };

    const request = () => {
        if (!ticking) {
            ticking = true;
            requestAnimationFrame(update);
        }
    };

    window.addEventListener("scroll", request, { passive: true });
    window.addEventListener("resize", request);
    reducedMotion.addEventListener("change", () => {
        [earth, content, bandMedia].forEach((el) => {
            if (el) {
                el.style.transform = "";
                el.style.opacity = "";
            }
        });
        request();
    });
    update();
}

/* ---------------- Scroll reveal ---------------- */

function initReveal() {
    const items = [...document.querySelectorAll(".reveal")];

    // Stagger siblings that enter together (cards in a row, list items).
    items.forEach((item) => {
        const siblings = [...item.parentElement.children].filter((el) => el.classList.contains("reveal"));
        if (siblings.length > 1) item.style.setProperty("--i", String(siblings.indexOf(item) % 3));
    });

    if (!("IntersectionObserver" in window) || reducedMotion.matches) {
        items.forEach((item) => item.classList.add("is-visible"));
        return;
    }
    const observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
            if (!entry.isIntersecting) return;
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
        });
    }, { rootMargin: "0px 0px -10% 0px", threshold: 0.08 });
    items.forEach((item) => observer.observe(item));
}

/* ---------------- Image fallbacks ---------------- */

/**
 * If a NASA image fails to load, hide it and let the gradient behind it
 * show instead, so there is never a broken-image icon.
 */
function initImageFallbacks() {
    document.querySelectorAll("img[data-fallback]").forEach((img) => {
        const container = img.closest(".hero-earth, .card-media, .band-media") || img.parentElement;
        const fail = () => container.classList.add("is-missing");
        if (img.complete && img.naturalWidth === 0 && img.getAttribute("src")) fail();
        img.addEventListener("error", fail);
    });
}

/* ---------------- Starfield ---------------- */

/**
 * A quiet starfield on one canvas. Star count scales with the screen area;
 * the slow twinkle runs only while the hero is visible and the tab is
 * active, and the field is static with reduced motion.
 */
function initStarfield() {
    const canvas = document.getElementById("starfield");
    if (!canvas || !canvas.getContext) return;
    const ctx = canvas.getContext("2d");
    let stars = [];
    let width = 0;
    let height = 0;
    let frame = null;
    let visible = true;
    let lastTime = 0;

    const draw = (time) => {
        ctx.clearRect(0, 0, width, height);
        const t = time / 1000;
        for (const star of stars) {
            const twinkle = reducedMotion.matches ? 1 : 0.75 + 0.25 * Math.sin(t * star.speed + star.phase);
            ctx.globalAlpha = star.base * twinkle;
            ctx.fillStyle = star.tint;
            ctx.beginPath();
            ctx.arc(star.x, star.y, star.r, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
    };

    const build = () => {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        width = canvas.clientWidth;
        height = canvas.clientHeight;
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const count = Math.min(220, Math.round((width * height) / 6500));
        stars = Array.from({ length: count }, () => {
            const bright = Math.random() < 0.06;
            return {
                x: Math.random() * width,
                y: Math.random() * height,
                r: bright ? 0.9 + Math.random() * 0.6 : 0.3 + Math.random() * 0.5,
                base: bright ? 0.75 : 0.2 + Math.random() * 0.4,
                speed: 0.3 + Math.random() * 0.8,
                phase: Math.random() * Math.PI * 2,
                tint: Math.random() < 0.2 ? "rgb(205, 222, 255)" : "rgb(255, 255, 255)",
            };
        });
        draw(performance.now());
    };

    const loop = (time) => {
        frame = null;
        if (!visible || document.hidden || reducedMotion.matches) return;
        if (time - lastTime > 50) {
            draw(time);
            lastTime = time;
        }
        frame = requestAnimationFrame(loop);
    };

    const start = () => {
        if (frame == null && visible && !document.hidden && !reducedMotion.matches) {
            frame = requestAnimationFrame(loop);
        }
    };

    new ResizeObserver(build).observe(canvas);
    new IntersectionObserver((entries) => {
        visible = entries[0].isIntersecting;
        start();
    }).observe(canvas);
    document.addEventListener("visibilitychange", start);
    reducedMotion.addEventListener("change", () => {
        draw(performance.now());
        start();
    });
}

/* ---------------- Start ---------------- */

setYear();
const nav = initNavigation();
initScrollMotion(nav);
initReveal();
initImageFallbacks();
initStarfield();
