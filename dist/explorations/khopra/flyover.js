/* Shared 3D scene for versions 06 to 08: a Mapbox map with terrain, the trail,
   the photo dots, the walker, and a camera that follows a target.
   Each page loads data.js, khopra.js, mapbox-gl.js, then this file. */
(function () {
  // config.js sets the token. See config.example.js.
  const TOKEN = window.MAPBOX_TOKEN;
  const { D, days } = K;

  // World pixels back to lon/lat (the inverse of K.xy).
  const lonLat = (mx, my) => [mx * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI];
  const toLonLat = (x, y) => lonLat(K.T.mx0 + (x / K.T.w) * (K.T.mx1 - K.T.mx0), K.T.my0 + (y / K.T.h) * (K.T.my1 - K.T.my0));

  // One line for the six walks. `cum` is the length up to each vertex, so the
  // bright part of the line ends exactly at the walker.
  const walks = days.filter((d) => d.tracks.main);
  const chain = [], cum = [];
  let length = 0;
  for (const d of walks) {
    const tr = d.tracks.main;
    tr.first = chain.length;
    tr.xy.forEach((p) => {
      if (chain.length) { const q = chain[chain.length - 1]; length += Math.hypot(p[0] - q[0], p[1] - q[1]); }
      chain.push(p);
      cum.push(length);
    });
  }
  function chainProgress(day, t) {
    const tr = day.tracks.main, a = K.at(tr, t);
    const f = (a.d - tr.pts[a.i - 1][3]) / Math.max(1, tr.pts[a.i][3] - tr.pts[a.i - 1][3]);
    return K.lerp(cum[tr.first + a.i - 1], cum[tr.first + a.i], K.clamp(f)) / length;
  }

  // The direction of travel at a point, from a look ahead along the track.
  function heading(tr, t) {
    const a = K.at(tr, Math.max(0, t - 0.04)), b = K.at(tr, Math.min(1, t + 0.12));
    return (Math.atan2(b.x - a.x, -(b.y - a.y)) * 180) / Math.PI;
  }

  const KHOPRA = D.places.find((p) => p.name === "Khopra Ridge");
  const HOME = { lng: KHOPRA.lon, lat: KHOPRA.lat, zoom: 12.4, pitch: 62, bearing: -20 };
  // Day 0: look from above Pokhara to the range.
  const ARRIVAL = { lng: 83.93, lat: 28.27, zoom: 10.6, pitch: 60, bearing: -38 };

  // Where the walker is on a day. `pos` runs 0 to 1 on the walk and 1 to 2 on the evening stroll.
  function sceneAt(day, pos) {
    if (!day.tracks.main) return { lng: K.pokhara.lon, lat: K.pokhara.lat, ele: 822, tr: null, progress: 0, camera: ARRIVAL };
    const tr = pos > 1 && day.tracks.eve ? day.tracks.eve : day.tracks.main;
    const t = tr.key === "eve" ? pos - 1 : Math.min(pos, 1);
    const w = K.at(tr, t);
    const [lng, lat] = toLonLat(w.x, w.y);
    return { lng, lat, ele: w.ele, d: w.d, sec: w.sec, tr, progress: chainProgress(day, Math.min(pos, 1)), camera: { lng, lat, bearing: heading(tr, t) } };
  }

  // Blend the positions of the two stops around a line on the screen.
  // stops: [{ y, pos, photo }] from top to bottom.
  function between(stops, mid) {
    let i = 0;
    while (i < stops.length - 2 && stops[i + 1].y < mid) i++;
    const a = stops[i], b = stops[i + 1];
    const pos = K.lerp(a.pos, b.pos, K.clamp((mid - a.y) / Math.max(1, b.y - a.y)));
    return { pos, near: Math.abs(mid - a.y) < Math.abs(b.y - mid) ? a : b };
  }

  function create(o) {
    const look = { line: "#47dbb4", casing: "rgba(13,15,16,0.7)", todo: "#ffffff", dot: "#0d0f10", dotRing: "#ffffff", labels: "light", ...o.look };
    const zoom = o.zoom || 13.7, pitch = o.pitch || 60;
    const api = { map: null, ready: false, sceneAt, between, HOME, ARRIVAL, zoom, pitch };
    if (!window.mapboxgl || !mapboxgl.supported()) {
      document.documentElement.classList.add("no-map");
      api.setTarget = api.setOrbit = api.paint = () => {};
      return api;
    }
    mapboxgl.accessToken = TOKEN;
    const map = (api.map = new mapboxgl.Map({
      container: o.container, style: o.style, config: o.config, interactive: false,
      center: [HOME.lng, HOME.lat], zoom: HOME.zoom, pitch: HOME.pitch, bearing: HOME.bearing, maxPitch: 78,
      attributionControl: false, logoPosition: o.logo || "bottom-right",
    }));
    map.addControl(new mapboxgl.AttributionControl({ compact: true }), o.logo || "bottom-right");

    map.on("style.load", () => {
      map.addSource("khopra-dem", { type: "raster-dem", url: "mapbox://mapbox.mapbox-terrain-dem-v1", tileSize: 512, maxzoom: 14 });
      map.setTerrain({ source: "khopra-dem", exaggeration: o.exaggeration || 1.2 });
      if (o.fog) map.setFog(o.fog);
      const fc = (features) => ({ type: "FeatureCollection", features });
      map.addSource("route", { type: "geojson", lineMetrics: true, data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: chain.map((p) => toLonLat(p[0], p[1])) } } });
      map.addSource("strolls", { type: "geojson", data: fc(days.filter((d) => d.tracks.eve).map((d) => ({ type: "Feature", properties: { day: d.n }, geometry: { type: "LineString", coordinates: d.tracks.eve.pts.map((p) => [p[0], p[1]]) } }))) });
      map.addSource("photos", { type: "geojson", data: fc(K.photos.map((p) => ({ type: "Feature", properties: { id: p.id, day: p.day }, geometry: { type: "Point", coordinates: [p.lon, p.lat] } }))) });
      map.addSource("walker", { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [HOME.lng, HOME.lat] } } });
      const round = { "line-cap": "round", "line-join": "round" };
      const glow = { "line-emissive-strength": 1 }, cglow = { "circle-emissive-strength": 1 };
      const add = (layer) => map.addLayer(o.slot ? { slot: o.slot, ...layer } : layer);
      add({ id: "route-todo", type: "line", source: "route", layout: round, paint: { ...glow, "line-color": look.todo, "line-opacity": 0.7, "line-width": 1.5, "line-dasharray": [1, 3] } });
      add({ id: "strolls-case", type: "line", source: "strolls", layout: round, paint: { ...glow, "line-color": look.casing, "line-width": 5 }, filter: ["<", ["get", "day"], 0] });
      add({ id: "strolls", type: "line", source: "strolls", layout: round, paint: { ...glow, "line-color": look.line, "line-width": 2.5 }, filter: ["<", ["get", "day"], 0] });
      add({ id: "route-case", type: "line", source: "route", layout: round, paint: { ...glow, "line-width": 8, "line-gradient": ["step", ["line-progress"], look.casing, 0.0001, "rgba(0,0,0,0)"] } });
      add({ id: "route-done", type: "line", source: "route", layout: round, paint: { ...glow, "line-width": 4, "line-gradient": ["step", ["line-progress"], look.line, 0.0001, "rgba(0,0,0,0)"] } });
      add({ id: "photos", type: "circle", source: "photos", paint: { ...cglow, "circle-radius": 4, "circle-color": look.dot, "circle-stroke-color": look.dotRing, "circle-stroke-width": 1.5 }, filter: ["<", ["get", "day"], 0] });
      add({ id: "photo-on", type: "circle", source: "photos", paint: { ...cglow, "circle-radius": 8, "circle-color": look.line, "circle-stroke-color": look.dot, "circle-stroke-width": 2 }, filter: ["==", ["get", "id"], ""] });
      add({ id: "walker-halo", type: "circle", source: "walker", paint: { ...cglow, "circle-radius": 16, "circle-color": look.line, "circle-opacity": 0.3 } });
      add({ id: "walker", type: "circle", source: "walker", paint: { ...cglow, "circle-radius": 7, "circle-color": look.line, "circle-stroke-color": "#ffffff", "circle-stroke-width": 2 } });
      api.ready = true;
      if (o.onReady) o.onReady();
    });
    map.on("error", () => {});

    // Place and peak names: flat on the screen, above their points.
    const far = [], peaks = [];
    // A style with its own place names sets labels to "none".
    for (const p of look.labels === "none" ? [] : [...D.places, ...D.peaks]) {
      const node = K.el("div", { class: "fly-label fly-label--" + look.labels + (p.note === undefined ? " fly-label--peak" : ""), text: p.name });
      new mapboxgl.Marker({ element: node, anchor: "bottom", offset: [0, -8] }).setLngLat([p.lon, p.lat]).addTo(map);
      if (p.note === undefined) peaks.push(node);
      else if (p.name !== "Pokhara") far.push(node);
    }
    let labelsOn = true, peaksOn = true;

    // The page sets a target. On each frame the camera closes a part of the gap.
    const cam = { ...HOME };
    let target = { ...HOME }, orbit = true, last = performance.now();
    const turn = (from, to) => from + ((((to - from) % 360) + 540) % 360) - 180;
    function frame(now) {
      const dt = Math.min(64, now - last);
      last = now;
      if (orbit && !K.REDUCED) target.bearing += dt * 0.004; // One turn in 90 seconds.
      const k = K.REDUCED ? 1 : 1 - Math.pow(0.9, dt / 16.7);
      const b = turn(cam.bearing, target.bearing);
      const moved = Math.abs(target.lng - cam.lng) + Math.abs(target.lat - cam.lat) > 1e-7 || Math.abs(target.zoom - cam.zoom) > 1e-3 || Math.abs(b - cam.bearing) > 1e-2 || Math.abs(target.pitch - cam.pitch) > 1e-2;
      if (moved) {
        cam.lng = K.lerp(cam.lng, target.lng, k);
        cam.lat = K.lerp(cam.lat, target.lat, k);
        cam.zoom = K.lerp(cam.zoom, target.zoom, k);
        cam.pitch = K.lerp(cam.pitch, target.pitch, k);
        cam.bearing = K.lerp(cam.bearing, b, orbit ? 1 : k * 0.6);
        target.bearing = b;
        map.jumpTo({ center: [cam.lng, cam.lat], zoom: cam.zoom, pitch: cam.pitch, bearing: cam.bearing });
        const on = cam.zoom > 11.4;
        if (on !== labelsOn) { labelsOn = on; for (const node of far) node.style.visibility = on ? "" : "hidden"; }
        // From very far away, the peak names sit on top of each other: hide them.
        const pk = cam.zoom > 8.8;
        if (pk !== peaksOn) { peaksOn = pk; for (const node of peaks) node.style.visibility = pk ? "" : "hidden"; }
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);

    // Aim the camera. Missing fields come from the page's default zoom and pitch.
    api.setTarget = (t) => { target = { zoom, pitch, bearing: target.bearing, ...t }; };
    api.setOrbit = (on) => { orbit = on; };

    // Update the layers: the walked line, the photo dots, and the walker.
    let lastDay = null, lastPhoto = null;
    api.paint = (n, progress, photo, at) => {
      if (!api.ready) return;
      const p = n < 0 ? 0.9999 : K.clamp(progress, 0.0001, 0.9999);
      map.setPaintProperty("route-done", "line-gradient", ["step", ["line-progress"], look.line, p, "rgba(0,0,0,0)"]);
      map.setPaintProperty("route-case", "line-gradient", ["step", ["line-progress"], look.casing, p, "rgba(0,0,0,0)"]);
      if (at) map.getSource("walker").setData({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: at } });
      if (n !== lastDay) {
        lastDay = n;
        for (const id of ["walker", "walker-halo"]) map.setLayoutProperty(id, "visibility", n < 0 ? "none" : "visible");
        map.setFilter("photos", ["<=", ["get", "day"], n]);
        for (const id of ["strolls", "strolls-case"]) map.setFilter(id, ["<=", ["get", "day"], n < 0 ? 99 : n]);
      }
      if (photo !== lastPhoto) {
        lastPhoto = photo;
        map.setFilter("photo-on", ["==", ["get", "id"], photo ? photo.id : ""]);
      }
    };
    return api;
  }

  window.Flyover = { create, sceneAt, between, toLonLat };
})();
