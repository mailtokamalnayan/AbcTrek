/* Shared engine for the layout explorations: the route model, an SVG map
   with a camera, an altitude lookup, scroll tracking, and a photo lightbox.
   Each layout page loads trek-data.js, then this file. */
(function () {
  const ROOT = "../../";
  const SVG_NS = "http://www.w3.org/2000/svg";
  const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Stops in trail order, with approximate altitude in metres.
  const STOPS = [
    { id: "Kathmandu", label: "Kathmandu", alt: 1400 },
    { id: "Pokhara", label: "Pokhara", alt: 820 },
    { id: "Ghandruk", label: "Ghandruk", alt: 1940 },
    { id: "Chomrung", label: "Chomrung", alt: 2170 },
    { id: "Dovan", label: "Dovan", alt: 2600 },
    { id: "Machapuchare", label: "Machapuchare BC", alt: 3700 },
    { id: "ABC", label: "Annapurna BC", alt: 4130 },
    { id: "Bamboo", label: "Bamboo", alt: 2310 },
    { id: "Jhinu-Hot-Spring", label: "Jhinu", alt: 1780 },
    { id: "Syauli-Bazaar", label: "Syauli Bazaar", alt: 1220 },
  ];
  // Start and end stop of each day.
  const DAY_STOPS = [[0, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9]];
  const SAMPLES = 800;

  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, min = 0, max = 1) => Math.min(max, Math.max(min, v));

  function svgEl(tag, attrs = {}, parent) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(el);
    return el;
  }

  // ---------- Route model ----------

  let modelPromise = null;
  function load() {
    if (!modelPromise) modelPromise = buildModel();
    return modelPromise;
  }

  async function buildModel() {
    const text = await fetch(ROOT + "img/map.svg").then((r) => r.text());
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    const width = parseFloat(doc.documentElement.getAttribute("viewBox").split(" ")[2]);
    const height = parseFloat(doc.documentElement.getAttribute("viewBox").split(" ")[3]);
    const dotsD = doc.getElementById("Shape").getAttribute("d");
    const trailGroup = doc.getElementById("trail-path");
    const trailOffset = parseTranslate(trailGroup.getAttribute("transform"));
    const pointsOffset = parseTranslate(doc.getElementById("points").getAttribute("transform"));

    // Measure the trail in a hidden SVG, because only live paths have a length.
    const probe = svgEl("svg", { width: 0, height: 0, style: "position:absolute;visibility:hidden" });
    document.body.appendChild(probe);
    const path = svgEl("path", { d: trailGroup.querySelector("path").getAttribute("d") }, probe);
    const total = path.getTotalLength();
    const samples = [];
    for (let i = 0; i <= SAMPLES; i++) {
      const p = path.getPointAtLength((i / SAMPLES) * total);
      samples.push({ x: p.x + trailOffset.x, y: p.y + trailOffset.y });
    }
    probe.remove();

    const stops = STOPS.map((stop) => {
      const c = doc.getElementById(stop.id);
      const x = parseFloat(c.getAttribute("cx")) + pointsOffset.x;
      const y = parseFloat(c.getAttribute("cy")) + pointsOffset.y;
      return { ...stop, x, y, len: nearestLength(samples, total, x, y) };
    });

    return { width, height, dotsD, total, samples, stops };
  }

  function parseTranslate(value) {
    const m = /translate\(([-\d.]+),\s*([-\d.]+)\)/.exec(value || "");
    return m ? { x: parseFloat(m[1]), y: parseFloat(m[2]) } : { x: 0, y: 0 };
  }

  function nearestLength(samples, total, x, y) {
    let best = 0;
    let bestD = Infinity;
    samples.forEach((s, i) => {
      const d = (s.x - x) ** 2 + (s.y - y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return (best / SAMPLES) * total;
  }

  function pointAt(model, len) {
    const f = clamp(len / model.total) * SAMPLES;
    const i = Math.floor(f);
    const a = model.samples[i];
    const b = model.samples[Math.min(i + 1, SAMPLES)];
    return { x: lerp(a.x, b.x, f - i), y: lerp(a.y, b.y, f - i) };
  }

  function dayRange(model, day) {
    const [a, b] = DAY_STOPS[day];
    return [model.stops[a].len, model.stops[b].len];
  }

  function photoLen(model, day, pos) {
    const [a, b] = dayRange(model, day);
    return lerp(a, b, pos);
  }

  function altitudeAt(model, len) {
    const s = model.stops;
    if (len <= s[0].len) return s[0].alt;
    for (let i = 1; i < s.length; i++) {
      if (len <= s[i].len) {
        return lerp(s[i - 1].alt, s[i].alt, (len - s[i - 1].len) / (s[i].len - s[i - 1].len || 1));
      }
    }
    return s[s.length - 1].alt;
  }

  function routeD(model, fromLen, toLen) {
    const a = Math.round(clamp(fromLen / model.total) * SAMPLES);
    const b = Math.round(clamp(toLen / model.total) * SAMPLES);
    if (b <= a) return "";
    let d = "";
    for (let i = a; i <= b; i++) {
      const p = model.samples[i];
      d += (i === a ? "M" : "L") + p.x.toFixed(2) + " " + p.y.toFixed(2);
    }
    return d;
  }

  // ---------- Map with a camera ----------
  // The dot map and route scale with the camera. Stops, labels, pins, and the
  // tip stay a constant size, so they sit in an overlay that is re-projected.

  function createMap(container, model, opts = {}) {
    const o = {
      dots: "var(--map-dots)",
      route: "var(--map-route)",
      trail: "var(--trail)",
      labels: true,
      ...opts,
    };
    const svg = svgEl("svg", { class: "trek-map", width: "100%", height: "100%", "aria-hidden": "true" });
    svg.style.display = "block";
    container.appendChild(svg);

    const world = svgEl("g", {}, svg);
    const dots = svgEl("path", { d: model.dotsD, fill: o.dots }, world);
    const routeAttrs = { fill: "none", "vector-effect": "non-scaling-stroke", "stroke-linecap": "round", "stroke-linejoin": "round" };
    svgEl("path", { ...routeAttrs, d: routeD(model, 0, model.total), stroke: o.route, "stroke-width": 2, "stroke-dasharray": "2 6" }, world);
    const segment = svgEl("path", { ...routeAttrs, stroke: o.trail, "stroke-width": 8, "stroke-opacity": 0.24 }, world);
    const visited = svgEl("path", { ...routeAttrs, stroke: o.trail, "stroke-width": 3 }, world);

    const overlay = svgEl("g", {}, svg);
    const pinLayer = svgEl("g", {}, overlay);
    const stopEls = model.stops.map((s) => {
      const g = svgEl("g", { class: "trek-stop" }, overlay);
      svgEl("circle", { r: 4 }, g);
      if (o.labels) {
        const t = svgEl("text", { x: 12, y: 4 }, g);
        t.textContent = s.label;
      }
      return g;
    });
    const tip = svgEl("g", { class: "trek-tip" }, overlay);
    svgEl("circle", { r: 16, class: "trek-tip__halo" }, tip);
    svgEl("circle", { r: 6, class: "trek-tip__dot" }, tip);

    let size = { w: 1, h: 1 };
    let fit = 1;
    const cam = { x: model.width / 2, y: model.height / 2, zoom: 1 };
    const target = { ...cam, ax: 0.5, ay: 0.5 };
    let progress = 0;
    let pins = [];
    let activePin = null;
    let raf = 0;

    function measure() {
      const r = container.getBoundingClientRect();
      size = { w: Math.max(1, r.width), h: Math.max(1, r.height) };
      fit = Math.min(size.w / model.width, size.h / model.height) * 0.9;
      schedule();
    }
    new ResizeObserver(measure).observe(container);

    function project(x, y) {
      const s = fit * cam.zoom;
      return { x: size.w * target.ax + (x - cam.x) * s, y: size.h * target.ay + (y - cam.y) * s };
    }

    function draw() {
      const s = fit * cam.zoom;
      world.setAttribute(
        "transform",
        `translate(${size.w * target.ax} ${size.h * target.ay}) scale(${s}) translate(${-cam.x} ${-cam.y})`
      );
      // The dots grow with the zoom, so fade them to keep the route in front.
      dots.style.opacity = clamp(1.6 / cam.zoom, 0.3, 1);
      model.stops.forEach((stop, i) => {
        const p = project(stop.x, stop.y);
        const el = stopEls[i];
        el.setAttribute("transform", `translate(${p.x} ${p.y})`);
        const next = model.stops[i + 1];
        let state = "future";
        if (progress >= stop.len - 0.5) state = next && progress >= next.len - 0.5 ? "past" : "present";
        el.dataset.state = state;
      });
      const t = pointAt(model, progress);
      const tp = project(t.x, t.y);
      tip.setAttribute("transform", `translate(${tp.x} ${tp.y})`);
      pins.forEach((pin) => {
        const p = project(pin.x, pin.y);
        pin.el.setAttribute("transform", `translate(${p.x} ${p.y})`);
        pin.screen = p;
      });
      if (o.onDraw) o.onDraw();
    }

    function tick() {
      raf = 0;
      const k = REDUCED ? 1 : 0.14;
      cam.x = lerp(cam.x, target.x, k);
      cam.y = lerp(cam.y, target.y, k);
      cam.zoom = lerp(cam.zoom, target.zoom, k);
      draw();
      const settled =
        Math.abs(cam.x - target.x) < 0.05 && Math.abs(cam.y - target.y) < 0.05 && Math.abs(cam.zoom - target.zoom) < 0.001;
      if (!settled) schedule();
    }

    function schedule() {
      if (!raf) raf = requestAnimationFrame(tick);
    }

    measure();

    return {
      svg,
      project,
      get pins() {
        return pins;
      },
      setProgress(len, segmentRange) {
        progress = clamp(len, 0, model.total);
        visited.setAttribute("d", routeD(model, 0, progress));
        segment.setAttribute("d", segmentRange ? routeD(model, segmentRange[0], segmentRange[1]) : "");
        schedule();
      },
      // Point the camera at a place on the map: { x, y } or { len }.
      look({ x, y, len, zoom = target.zoom, ax = target.ax, ay = target.ay }) {
        if (len != null) ({ x, y } = pointAt(model, len));
        Object.assign(target, { x, y, zoom, ax, ay });
        schedule();
      },
      jump() {
        Object.assign(cam, { x: target.x, y: target.y, zoom: target.zoom });
        draw();
      },
      setPins(list) {
        pinLayer.replaceChildren();
        pins = list.map((pin) => {
          const el = svgEl("g", { class: "trek-pin" }, pinLayer);
          svgEl("circle", { r: 4 }, el);
          return { ...pin, el };
        });
        activePin = null;
        schedule();
      },
      setActivePin(id) {
        if (activePin === id) return;
        activePin = id;
        pins.forEach((pin) => pin.el.classList.toggle("is-active", pin.id === id));
        schedule();
      },
    };
  }

  // ---------- Scroll tracking ----------
  // Returns the section that crosses the reading line and how far through it
  // the line is (0 at its top edge, 1 at its bottom edge).

  function readingPosition(sections, line = 0.5) {
    const y = innerHeight * line;
    let index = 0;
    for (let i = 0; i < sections.length; i++) {
      if (sections[i].getBoundingClientRect().top <= y) index = i;
    }
    const r = sections[index].getBoundingClientRect();
    return { index, fraction: clamp((y - r.top) / (r.height || 1)) };
  }

  function onScrollFrame(fn) {
    let queued = false;
    const run = () => {
      queued = false;
      fn();
    };
    const queue = () => {
      if (!queued) {
        queued = true;
        requestAnimationFrame(run);
      }
    };
    addEventListener("scroll", queue, { passive: true });
    addEventListener("resize", queue);
    queue();
  }

  // ---------- Lightbox ----------
  // A native <dialog>: it traps focus and closes on Escape. It enters with a
  // scale from 0.96 and a fade (240ms ease-out). It exits faster (160ms).
  // Arrow keys change the photo with no motion.

  let box = null;
  function lightbox() {
    if (box) return box;
    const style = document.createElement("style");
    style.textContent = `
      .trek-lightbox { border: 0; padding: 0; max-width: none; max-height: none; width: 100vw; height: 100dvh; background: transparent; }
      .trek-lightbox::backdrop { background: rgb(18 20 22 / 0.88); opacity: 0; transition: opacity 240ms cubic-bezier(0.23, 1, 0.32, 1); }
      .trek-lightbox.is-in::backdrop { opacity: 1; }
      .trek-lightbox__stage { position: absolute; inset: 0; display: grid; place-items: center; padding: 64px 96px; }
      .trek-lightbox figure { margin: 0; display: grid; gap: 16px; justify-items: center; opacity: 0; scale: 0.96;
        transition: opacity 240ms cubic-bezier(0.23, 1, 0.32, 1), scale 240ms cubic-bezier(0.23, 1, 0.32, 1); }
      .trek-lightbox.is-in figure { opacity: 1; scale: 1; }
      .trek-lightbox.is-out::backdrop, .trek-lightbox.is-out figure { transition-duration: 160ms; transition-timing-function: ease-in; }
      .trek-lightbox img { max-width: 100%; max-height: calc(100dvh - 160px); border-radius: 4px; }
      .trek-lightbox figcaption { color: rgb(255 255 255 / 0.72); font-size: 14px; line-height: 20px; text-align: center; min-height: 20px; }
      .trek-lightbox button { position: absolute; display: grid; place-items: center; width: 48px; height: 48px; border: 0; border-radius: 999px;
        background: rgb(255 255 255 / 0.08); color: #fff; font: 20px/1 system-ui; cursor: pointer; transition: background-color 150ms ease, scale 150ms ease-out; }
      .trek-lightbox button:active { scale: 0.96; }
      .trek-lightbox button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
      @media (hover: hover) and (pointer: fine) { .trek-lightbox button:hover { background: rgb(255 255 255 / 0.16); } }
      .trek-lightbox [data-close] { top: 16px; right: 16px; }
      .trek-lightbox [data-prev] { left: 24px; top: 50%; translate: 0 -50%; }
      .trek-lightbox [data-next] { right: 24px; top: 50%; translate: 0 -50%; }
      @media (prefers-reduced-motion: reduce) { .trek-lightbox::backdrop, .trek-lightbox figure { transition: none; } }`;
    document.head.appendChild(style);

    const dialog = document.createElement("dialog");
    dialog.className = "trek-lightbox";
    dialog.setAttribute("aria-label", "Photo viewer");
    dialog.innerHTML = `
      <div class="trek-lightbox__stage"><figure><img alt=""><figcaption></figcaption></figure></div>
      <button type="button" data-prev aria-label="Previous photo">←</button>
      <button type="button" data-next aria-label="Next photo">→</button>
      <button type="button" data-close aria-label="Close photo viewer">✕</button>`;
    document.body.appendChild(dialog);
    const img = dialog.querySelector("img");
    const caption = dialog.querySelector("figcaption");
    let list = [];
    let index = 0;
    let closing = 0;

    function show(i) {
      index = (i + list.length) % list.length;
      img.src = list[index].src;
      img.alt = list[index].alt || "Trek photo";
      caption.textContent = list[index].caption || "";
    }
    function close() {
      if (!dialog.open || closing) return;
      dialog.classList.remove("is-in");
      dialog.classList.add("is-out");
      closing = setTimeout(() => {
        dialog.close();
        dialog.classList.remove("is-out");
        closing = 0;
      }, REDUCED ? 0 : 160);
    }
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      close();
    });
    dialog.addEventListener("click", (e) => {
      if (e.target.closest("[data-close]") || e.target.classList.contains("trek-lightbox__stage")) close();
      if (e.target.closest("[data-prev]")) show(index - 1);
      if (e.target.closest("[data-next]")) show(index + 1);
    });
    dialog.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft") show(index - 1);
      if (e.key === "ArrowRight") show(index + 1);
    });

    box = {
      open(photos, i = 0) {
        list = photos;
        show(i);
        clearTimeout(closing);
        closing = 0;
        dialog.classList.remove("is-out");
        dialog.showModal();
        requestAnimationFrame(() => dialog.classList.add("is-in"));
      },
    };
    return box;
  }

  // All photos in reading order, for the lightbox.
  function allPhotos() {
    return window.TREK_DAYS.flatMap((day, d) =>
      day.photos.map(([file, pos, alt]) => ({
        src: ROOT + "img/journey/" + file,
        file,
        day: d,
        pos,
        alt,
        caption: alt || `Day ${day.n} · ${day.title}`,
      }))
    );
  }

  window.Trek = {
    ROOT,
    REDUCED,
    DAYS: window.TREK_DAYS,
    DAY_STOPS,
    load,
    createMap,
    pointAt,
    dayRange,
    photoLen,
    altitudeAt,
    readingPosition,
    onScrollFrame,
    lightbox,
    allPhotos,
    lerp,
    clamp,
  };
})();
