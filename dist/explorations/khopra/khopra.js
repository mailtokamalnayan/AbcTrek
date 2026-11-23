/* Shared engine for the Khopra Ridge explorations: the route model, a map with
   a camera, altitude profiles, scroll tracking, and a photo lightbox.
   Each page loads data.js, then this file. */
(function () {
  const D = window.KHOPRA;
  const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const SVG_NS = "http://www.w3.org/2000/svg";
  const T = D.regions.trek;
  const W = D.regions.wide;

  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, min = 0, max = 1) => Math.min(max, Math.max(min, v));
  const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const ft = (m) => Math.round((m * 3.28084) / 10) * 10;
  const num = (v) => v.toLocaleString("en-US");

  function el(tag, attrs = {}, parent) {
    const node = document.createElement(tag);
    for (const k in attrs) {
      if (k === "text") node.textContent = attrs[k];
      else if (k === "html") node.innerHTML = attrs[k];
      else node.setAttribute(k, attrs[k]);
    }
    if (parent) parent.appendChild(node);
    return node;
  }
  function svgEl(tag, attrs = {}, parent) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const k in attrs) node.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(node);
    return node;
  }

  // ---------- Route model ----------
  // World units are the pixels of the trek relief image. The wide relief image
  // sits in the same space, so one camera serves both.

  const mercX = (lon) => (lon + 180) / 360;
  const mercY = (lat) => (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;
  const xy = (lon, lat) => [
    ((mercX(lon) - T.mx0) / (T.mx1 - T.mx0)) * T.w,
    ((mercY(lat) - T.my0) / (T.my1 - T.my0)) * T.h,
  ];
  const wideRect = (() => {
    const sx = T.w / (T.mx1 - T.mx0), sy = T.h / (T.my1 - T.my0);
    return { x: (W.mx0 - T.mx0) * sx, y: (W.my0 - T.my0) * sy, w: (W.mx1 - W.mx0) * sx, h: (W.my1 - W.my0) * sy };
  })();

  const days = D.days;
  const photos = [];
  for (const day of days) {
    for (const key in day.tracks) {
      const tr = day.tracks[key];
      tr.day = day.n;
      tr.key = key;
      tr.total = tr.pts[tr.pts.length - 1][3];
      tr.xy = tr.pts.map((p) => xy(p[0], p[1]));
    }
    day.photos.forEach((p) => {
      p.day = day.n;
      [p.x, p.y] = xy(p.lon, p.lat);
      p.index = photos.length;
      photos.push(p);
    });
  }
  const photoById = Object.fromEntries(photos.map((p) => [p.id, p]));
  D.places.forEach((p) => ([p.x, p.y] = xy(p.lon, p.lat)));
  D.peaks.forEach((p) => ([p.x, p.y] = xy(p.lon, p.lat)));
  const transfers = D.transfers.map((t) => ({ day: t.day, a: xy(...t.from), b: xy(...t.to) }));
  const kathmandu = xy(D.kathmandu.lon, D.kathmandu.lat);
  const pokhara = D.places[0];

  // The point at a fraction of the track distance.
  function at(tr, t) {
    const d = clamp(t) * tr.total;
    const pts = tr.pts;
    let i = 1;
    while (i < pts.length - 1 && pts[i][3] < d) i++;
    const a = pts[i - 1], b = pts[i];
    const f = b[3] === a[3] ? 0 : clamp((d - a[3]) / (b[3] - a[3]));
    return {
      x: lerp(tr.xy[i - 1][0], tr.xy[i][0], f),
      y: lerp(tr.xy[i - 1][1], tr.xy[i][1], f),
      ele: lerp(a[2], b[2], f),
      d,
      sec: lerp(a[4], b[4], f),
      i,
    };
  }

  // SVG path data for the part of a track between two fractions.
  function pathD(tr, t0 = 0, t1 = 1) {
    if (t1 <= t0) return "";
    const a = at(tr, t0), b = at(tr, t1);
    let d = "M" + a.x.toFixed(1) + " " + a.y.toFixed(1);
    for (let i = a.i; i < b.i; i++) d += "L" + tr.xy[i][0].toFixed(1) + " " + tr.xy[i][1].toFixed(1);
    return d + "L" + b.x.toFixed(1) + " " + b.y.toFixed(1);
  }

  // A soft curve for the legs with no GPS track (the flight and the jeep rides).
  function arcD(a, b, bend = 0.18) {
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    const cx = mx - (b[1] - a[1]) * bend, cy = my + (b[0] - a[0]) * bend;
    return `M${a[0].toFixed(1)} ${a[1].toFixed(1)}Q${cx.toFixed(1)} ${cy.toFixed(1)} ${b[0].toFixed(1)} ${b[1].toFixed(1)}`;
  }

  function boundsOf(points) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of points) {
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
    return [x0, y0, x1, y1];
  }
  function dayBounds(n) {
    const day = days[n];
    if (n === 0) return boundsOf([[pokhara.x - 900, pokhara.y - 800], [pokhara.x + 900, pokhara.y + 400]]);
    const pts = [];
    for (const key in day.tracks) pts.push(...day.tracks[key].xy);
    return boundsOf(pts);
  }
  const trekBounds = boundsOf(days.slice(1).flatMap((d) => d.tracks.main.xy));
  const regionBounds = boundsOf([[trekBounds[0], trekBounds[1]], [pokhara.x, pokhara.y], [trekBounds[2], trekBounds[3]]]);

  // Local time on a track, from its start clock and the seconds walked.
  function clockAt(tr, sec) {
    const [h, m] = tr.start.split(":").map(Number);
    const s = h * 3600 + m * 60 + sec;
    return String(Math.floor(s / 3600) % 24).padStart(2, "0") + ":" + String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  }

  // ---------- Map with a camera ----------
  // The relief images and the route scale with the camera. Labels and pins keep
  // a constant size, so they sit in an overlay that is placed again on each move.

  function createMap(container, opts = {}) {
    const o = { theme: "light", places: true, peaks: true, ...opts };
    container.classList.add("kmap", "kmap--" + o.theme);
    const world = el("div", { class: "kmap-world" }, container);
    world.style.width = T.w + "px";
    world.style.height = T.h + "px";
    const img = (src, r) => {
      const node = el("img", { src: `img/relief-${src}-${o.theme}.jpg`, alt: "", draggable: "false", decoding: "async" }, world);
      Object.assign(node.style, { left: r.x + "px", top: r.y + "px", width: r.w + "px", height: r.h + "px" });
      return node;
    };
    img("wide", wideRect);
    img("trek", { x: 0, y: 0, w: T.w, h: T.h }).className = "kmap-detail";
    const svg = svgEl("svg", { class: "kmap-lines", width: T.w, height: T.h, viewBox: `0 0 ${T.w} ${T.h}`, "aria-hidden": "true" }, world);
    const over = el("div", { class: "kmap-over" }, container);

    const view = { x: 0, y: 0, k: 1 };
    const markers = [];
    const listeners = [];
    let lastFit = null;
    let raf = 0;

    function render() {
      world.style.transform = `translate3d(${(-view.x * view.k).toFixed(2)}px,${(-view.y * view.k).toFixed(2)}px,0) scale(${view.k.toFixed(5)})`;
      for (const m of markers) {
        m.el.style.transform = `translate3d(${((m.x - view.x) * view.k).toFixed(1)}px,${((m.y - view.y) * view.k).toFixed(1)}px,0)`;
      }
      for (const fn of listeners) fn(view);
    }

    // The view that shows a bounding box inside the padding: [top, right, bottom, left].
    function viewFor(b, pad = [48, 48, 48, 48], maxK = 6) {
      const w = container.clientWidth, h = container.clientHeight;
      const iw = Math.max(40, w - pad[1] - pad[3]), ih = Math.max(40, h - pad[0] - pad[2]);
      const k = Math.min(maxK, iw / Math.max(1, b[2] - b[0]), ih / Math.max(1, b[3] - b[1]));
      return {
        k,
        x: (b[0] + b[2]) / 2 - (pad[3] + iw / 2) / k,
        y: (b[1] + b[3]) / 2 - (pad[0] + ih / 2) / k,
      };
    }

    function setView(v) {
      cancelAnimationFrame(raf);
      Object.assign(view, v);
      render();
    }

    // Move the camera in a set time. A new call starts from the current view.
    function flyTo(v, duration = 900) {
      cancelAnimationFrame(raf);
      if (REDUCED || duration <= 0) return setView(v);
      const from = { ...view };
      const start = performance.now();
      const step = (now) => {
        const t = easeInOut(clamp((now - start) / duration));
        // Zoom in log space, so the speed looks even.
        view.k = Math.exp(lerp(Math.log(from.k), Math.log(v.k), t));
        const cw = container.clientWidth / 2, ch = container.clientHeight / 2;
        const cx = lerp(from.x + cw / from.k, v.x + cw / v.k, t), cy = lerp(from.y + ch / from.k, v.y + ch / v.k, t);
        view.x = cx - cw / view.k;
        view.y = cy - ch / view.k;
        render();
        if (t < 1) raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    }

    // Follow a target that changes on each scroll event. The camera closes a
    // part of the gap on each frame, so it never jumps.
    let target = null;
    function chase(v) {
      if (REDUCED) return setView(v);
      const running = target !== null;
      target = v;
      if (running) return;
      cancelAnimationFrame(raf);
      const step = () => {
        const cw = container.clientWidth / 2, ch = container.clientHeight / 2;
        const k = Math.exp(lerp(Math.log(view.k), Math.log(target.k), 0.12));
        const cx = lerp(view.x + cw / view.k, target.x + cw / target.k, 0.12);
        const cy = lerp(view.y + ch / view.k, target.y + ch / target.k, 0.12);
        view.k = k;
        view.x = cx - cw / k;
        view.y = cy - ch / k;
        render();
        const done = Math.abs(Math.log(k / target.k)) < 0.002 && Math.abs(cx - target.x - cw / target.k) * k < 0.5 && Math.abs(cy - target.y - ch / target.k) * k < 0.5;
        if (done) target = null;
        else raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    }

    function fit(b, { pad, maxK, duration = 900, mode = "fly" } = {}) {
      lastFit = { b, pad, maxK };
      const v = viewFor(b, pad, maxK);
      if (mode === "set") setView(v);
      else if (mode === "chase") chase(v);
      else flyTo(v, duration);
    }

    function addMarker(x, y, node) {
      over.appendChild(node);
      const m = { x, y, el: node };
      markers.push(m);
      node.style.transform = `translate3d(${((x - view.x) * view.k).toFixed(1)}px,${((y - view.y) * view.k).toFixed(1)}px,0)`;
      return m;
    }

    function line(attrs) {
      return svgEl("path", { fill: "none", "vector-effect": "non-scaling-stroke", "stroke-linecap": "round", "stroke-linejoin": "round", ...attrs }, svg);
    }

    if (o.peaks) {
      for (const p of D.peaks) {
        addMarker(p.x, p.y, el("div", { class: "kmap-peak", html: `<i></i><span>${p.name}<small>${num(ft(p.ele))} ft</small></span>` }));
      }
    }
    const placeEls = {};
    if (o.places) {
      for (const p of D.places) {
        const side = p.name === "Muldai viewpoint" || p.name === "Swanta" || p.name === "Ghara" ? " kmap-place--left" : "";
        placeEls[p.name] = addMarker(p.x, p.y, el("div", { class: "kmap-place" + side, html: `<i></i><span>${p.name}</span>` })).el;
      }
    }

    new ResizeObserver(() => {
      if (lastFit && !target) setView(viewFor(lastFit.b, lastFit.pad, lastFit.maxK));
      else render();
    }).observe(container);

    return {
      el: container, svg, over, view, placeEls,
      setView, flyTo, chase, fit, viewFor, addMarker, line, refresh: render,
      onView: (fn) => listeners.push(fn),
      toScreen: (x, y) => [(x - view.x) * view.k, (y - view.y) * view.k],
    };
  }

  // Draw the routes that every map shows: the jeep rides, the flight, and each
  // day's walk as a faint line. Returns the lines, so a page can style them.
  function drawRoutes(map) {
    const out = { flight: null, transfers: [], days: {}, walked: {} };
    out.flight = map.line({ class: "kroute kroute--ride", d: arcD(kathmandu, [pokhara.x, pokhara.y], -0.06) });
    for (const t of transfers) out.transfers.push(map.line({ class: "kroute kroute--ride", d: arcD(t.a, t.b, t.day === 1 ? 0.12 : 0.1), "data-day": t.day }));
    for (const day of days) {
      for (const key in day.tracks) {
        const id = day.n + key;
        out.days[id] = map.line({ class: "kroute kroute--todo" + (key === "eve" ? " kroute--eve" : ""), d: pathD(day.tracks[key]), "data-day": day.n });
      }
    }
    for (const day of days) {
      for (const key in day.tracks) {
        out.walked[day.n + key] = map.line({ class: "kroute kroute--done" + (key === "eve" ? " kroute--eve" : ""), d: "", "data-day": day.n });
      }
    }
    return out;
  }

  // ---------- Altitude profile ----------

  // Path data for a track's altitude profile in a w × h box. `range` is [min, max] in metres.
  function profile(tr, w, h, range, x0 = 0, x1 = 1) {
    const [lo, hi] = range;
    const pts = tr.pts.map((p) => [lerp(x0, x1, p[3] / tr.total) * w, h - ((p[2] - lo) / (hi - lo)) * h]);
    const lineD = "M" + pts.map((p) => p[0].toFixed(1) + " " + p[1].toFixed(1)).join("L");
    const areaD = lineD + `L${pts[pts.length - 1][0].toFixed(1)} ${h}L${pts[0][0].toFixed(1)} ${h}Z`;
    return { line: lineD, area: areaD, x: (t) => lerp(x0, x1, t) * w, y: (ele) => h - ((ele - lo) / (hi - lo)) * h };
  }

  // ---------- Scroll ----------

  // Call fn on scroll and resize, at most once per frame.
  function onScroll(fn) {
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
    run();
  }

  // How far a line of the viewport has moved through an element: 0 at its top, 1 at its bottom.
  function progressOf(node, lineAt = 0.5) {
    const r = node.getBoundingClientRect();
    return clamp((innerHeight * lineAt - r.top) / Math.max(1, r.height));
  }

  // ---------- Photos ----------

  const src = (p, size = "l") => `img/${size}/${p.id}.jpg`;

  // An <img> that keeps its space before it loads.
  function photoImg(p, { size = "s", lazy = true, sizes } = {}) {
    const node = el("img", { alt: p.alt, width: p.w, height: p.h, decoding: "async" });
    if (lazy) node.loading = "lazy";
    if (size === "auto") {
      const big = Math.round((p.w / 720) * 2000);
      node.srcset = `${src(p, "s")} ${p.w}w, ${src(p, "l")} ${big}w`;
      node.sizes = sizes || "100vw";
      node.src = src(p, "l");
    } else node.src = src(p, size);
    return node;
  }

  // One lightbox for the page. open(id) shows a photo; the arrow keys change it.
  function createLightbox(list = photos, onChange) {
    const dlg = el("dialog", { class: "klight", "aria-label": "Photo" }, document.body);
    dlg.innerHTML =
      '<button class="klight-close" aria-label="Close photo">Close</button>' +
      '<button class="klight-nav klight-prev" aria-label="Previous photo">←</button>' +
      '<figure><img alt=""><figcaption></figcaption></figure>' +
      '<button class="klight-nav klight-next" aria-label="Next photo">→</button>';
    const image = dlg.querySelector("img"), cap = dlg.querySelector("figcaption");
    let i = 0;
    function show(n) {
      i = (n + list.length) % list.length;
      const p = list[i];
      image.src = src(p, "l");
      image.alt = p.alt;
      image.style.aspectRatio = p.w + " / " + p.h;
      const day = days[p.day];
      cap.textContent = `Day ${p.day} · ${p.caption || p.alt} · ${num(ft(p.ele))} ft`;
      cap.title = day.route;
      if (onChange) onChange(p);
    }
    dlg.querySelector(".klight-prev").onclick = () => show(i - 1);
    dlg.querySelector(".klight-next").onclick = () => show(i + 1);
    dlg.querySelector(".klight-close").onclick = () => dlg.close();
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) dlg.close();
    });
    dlg.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft") show(i - 1);
      if (e.key === "ArrowRight") show(i + 1);
    });
    return {
      open(id) {
        show(list.findIndex((p) => p.id === id));
        dlg.showModal();
      },
    };
  }

  // Fill a container with the paragraphs of a list of strings.
  function paras(list, parent) {
    for (const text of list) el("p", { text }, parent);
  }

  // The numbers for a day: the watch gives the walk, the post gives the steps.
  function dayStats(day) {
    const t = day.tracks.main;
    const out = [];
    if (t) out.push(["Walk", t.km + " km"], ["Climb", num(ft(t.up)) + " ft"], ["Descent", num(ft(t.down)) + " ft"], ["On the trail", t.start + " – " + t.end]);
    out.push(["Steps", num(day.steps)], ["Night at", num(day.altFt) + " ft"]);
    return out;
  }
  const dateLabel = (day) => new Date(day.date + "T00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" });

  // A day as a line of positions: 0 to 1 is the walk, 1 to 2 is the evening stroll.
  // Photos away from the track sit at the start or at the end.
  function photoPos(p) {
    if (p.track === "main") return p.t;
    if (p.track === "eve") return 1 + p.t;
    return p.id === "R0003300" ? 9 : 0;
  }
  const dayEnd = (day) => (day.tracks.eve ? 2 : day.tracks.main ? 1 : 0);

  window.K = {
    dayStats, dateLabel, photoPos, dayEnd,
    D, days, photos, photoById, transfers, kathmandu, pokhara, REDUCED, T,
    lerp, clamp, easeInOut, ft, num, el, svgEl,
    xy, at, pathD, arcD, boundsOf, dayBounds, trekBounds, regionBounds, clockAt,
    createMap, drawRoutes, profile, onScroll, progressOf,
    src, photoImg, createLightbox, paras,
  };
})();
