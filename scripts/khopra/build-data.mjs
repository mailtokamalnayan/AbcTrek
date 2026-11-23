// Build the data for the Khopra Ridge explorations.
//
//   node scripts/khopra/build-data.mjs <gpx-folder> <cache-folder>
//
// Input:  the COROS GPX files, and terrain tiles (downloaded to the cache folder).
// Output: dist/explorations/khopra/data.js, four relief images with contour lines,
//         and dark map tiles for the 3D version. Add --no-tiles to skip the tiles.
// The script needs ImageMagick ("magick") to read and write images.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as C from './content.mjs'

const [gpxDir, cacheDir] = process.argv.slice(2)
if (!gpxDir || !cacheDir) throw new Error('Usage: build-data.mjs <gpx-folder> <cache-folder>')
const OUT = join(dirname(fileURLToPath(import.meta.url)), '../../dist/explorations/khopra')
mkdirSync(join(OUT, 'img'), { recursive: true })
mkdirSync(cacheDir, { recursive: true })

const TILE = 256
const NPT_OFFSET = 5.75 * 3600 // Nepal time is UTC+5:45.
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v))
const lerp = (a, b, t) => a + (b - a) * t
const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t) }
const round = (v, p = 1) => Math.round(v * 10 ** p) / 10 ** p

// ---------- Web Mercator ----------

const mercX = (lon) => (lon + 180) / 360
const mercY = (lat) => (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2

// ---------- Terrain ----------

// A region is a block of terrain tiles. Its image covers the tiles exactly,
// so a page projects lon/lat to image pixels with one linear step.
async function loadRegion(name, z, [west, south, east, north]) {
  const n = 2 ** z
  const x0 = Math.floor(mercX(west) * n), x1 = Math.floor(mercX(east) * n)
  const y0 = Math.floor(mercY(north) * n), y1 = Math.floor(mercY(south) * n)
  const cols = x1 - x0 + 1, rows = y1 - y0 + 1
  const w = cols * TILE, h = rows * TILE
  const ele = new Float32Array(w * h)
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const file = join(cacheDir, `${z}-${tx}-${ty}.png`)
      if (!existsSync(file)) {
        const res = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${tx}/${ty}.png`)
        if (!res.ok) throw new Error(`Tile ${z}/${tx}/${ty}: ${res.status}`)
        writeFileSync(file, Buffer.from(await res.arrayBuffer()))
      }
      const rgb = execFileSync('magick', [file, '-depth', '8', 'rgb:-'], { maxBuffer: 1 << 24 })
      for (let py = 0; py < TILE; py++) {
        for (let px = 0; px < TILE; px++) {
          const i = (py * TILE + px) * 3
          ele[((ty - y0) * TILE + py) * w + (tx - x0) * TILE + px] = rgb[i] * 256 + rgb[i + 1] + rgb[i + 2] / 256 - 32768
        }
      }
    }
  }
  const midLat = (south + north) / 2
  return {
    name, z, w, h, ele, x0, y0, cols, rows,
    // Mercator bounds of the image, in the 0..1 world square.
    mx0: x0 / n, my0: y0 / n, mx1: (x1 + 1) / n, my1: (y1 + 1) / n,
    metresPerPx: (40075016.7 * Math.cos((midLat * Math.PI) / 180)) / (n * TILE),
  }
}

const regionXY = (r, lon, lat) => [
  ((mercX(lon) - r.mx0) / (r.mx1 - r.mx0)) * r.w,
  ((mercY(lat) - r.my0) / (r.my1 - r.my0)) * r.h,
]

function eleAt(r, lon, lat) {
  const [x, y] = regionXY(r, lon, lat)
  const xi = clamp(Math.round(x), 0, r.w - 1), yi = clamp(Math.round(y), 0, r.h - 1)
  return r.ele[yi * r.w + xi]
}

// Paint the relief: an elevation tint, snow on the high ground, a hillshade
// with the light from the north-west, and contour lines.
function paintRelief(r, theme, file, interval, majorEvery) {
  const { w, h } = r
  // Blur the terrain a little, so the contour lines stay calm.
  let ele = r.ele
  for (let pass = 0; pass < 2; pass++) {
    const next = new Float32Array(ele)
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      next[i] = (ele[i] * 4 + ele[i - 1] + ele[i + 1] + ele[i - w] + ele[i + w]) / 8
    }
    ele = next
  }
  const out = Buffer.alloc(w * h * 3)
  const P = theme === 'dark'
    ? { low: [26, 31, 33], high: [56, 60, 60], snow: [132, 140, 144], lo: 0.55, hi: 1.45, line: [170, 180, 180], minor: 0.07, major: 0.16 }
    : { low: [220, 224, 208], high: [240, 236, 224], snow: [255, 255, 255], lo: 0.76, hi: 1.08, line: [96, 102, 84], minor: 0.13, major: 0.3 }
  const az = (315 * Math.PI) / 180, alt = (45 * Math.PI) / 180
  const lx = Math.sin(az) * Math.cos(alt), ly = -Math.cos(az) * Math.cos(alt), lz = Math.sin(alt)
  const at = (x, y) => ele[clamp(y, 0, h - 1) * w + clamp(x, 0, w - 1)]
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Gradient in metres per pixel (Horn's method). Image y points south.
      const gx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1)) / 8
      const gy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1)) / 8
      const dzdx = (gx * 1.4) / r.metresPerPx, dzdy = (gy * 1.4) / r.metresPerPx
      const lit = (-dzdx * lx - dzdy * ly + lz) / Math.hypot(dzdx, dzdy, 1)
      const shade = lerp(P.lo, P.hi, clamp((lit - 0.1) / 0.85))
      const e = at(x, y)
      const hole = r.ele[y * w + x] < 200 // A gap in the terrain data: paint it flat.
      const tint = smooth(600, 4200, e), snow = smooth(4500, 5300, e)
      // Distance in pixels to the nearest contour level.
      const level = Math.round(e / interval)
      const dist = Math.abs(e - level * interval) / Math.max(Math.hypot(gx, gy), interval / 14)
      const isMajor = level % majorEvery === 0
      const line = hole ? 0 : clamp((isMajor ? 1.1 : 0.85) - dist) * (isMajor ? P.major : P.minor)
      const i = (y * w + x) * 3
      for (let c = 0; c < 3; c++) {
        const base = lerp(lerp(P.low[c], P.high[c], tint), P.snow[c], snow)
        const v = hole ? P.snow[c] : base * lerp(shade, lerp(shade, 1, 0.35), snow)
        out[i + c] = clamp(Math.round(lerp(v, P.line[c], line)), 0, 255)
      }
    }
  }
  execFileSync('magick', ['-size', `${w}x${h}`, '-depth', '8', 'rgb:-', '-quality', '82', file], { input: out })
}

// Douglas-Peucker on [x, y, ...] points.
function simplify(pts, tol) {
  if (pts.length < 3) return pts
  const keep = new Uint8Array(pts.length)
  keep[0] = keep[pts.length - 1] = 1
  const stack = [[0, pts.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()
    const [ax, ay] = pts[a], [bx, by] = pts[b]
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1
    let best = 0, bestI = -1
    for (let i = a + 1; i < b; i++) {
      const d = len === 1 && !dx && !dy
        ? Math.hypot(pts[i][0] - ax, pts[i][1] - ay)
        : Math.abs(dy * (pts[i][0] - ax) - dx * (pts[i][1] - ay)) / len
      if (d > best) { best = d; bestI = i }
    }
    if (best > tol) { keep[bestI] = 1; stack.push([a, bestI], [bestI, b]) }
  }
  return pts.filter((_, i) => keep[i])
}

// ---------- Map tiles for the 3D version ----------

// Cut a relief image into 256 px map tiles, from its own zoom down to minZ.
// MapLibre drapes tiles on 3D terrain without gaps; one large image gets clipped.
function writeTiles(r, file, minZ) {
  let count = 0
  for (let z = r.z; z >= minZ; z--) {
    const scale = 2 ** (r.z - z), size = scale * TILE
    for (let ty = Math.floor(r.y0 / scale); ty <= Math.floor((r.y0 + r.rows - 1) / scale); ty++) {
      for (let tx = Math.floor(r.x0 / scale); tx <= Math.floor((r.x0 + r.cols - 1) / scale); tx++) {
        const dir = join(OUT, 'img/tiles', String(z), String(tx))
        mkdirSync(dir, { recursive: true })
        const x = (tx * scale - r.x0) * TILE, y = (ty * scale - r.y0) * TILE
        const geo = `${size}x${size}${x < 0 ? '-' : '+'}${Math.abs(x)}${y < 0 ? '-' : '+'}${Math.abs(y)}!`
        execFileSync('magick', [file, '-crop', geo, '-background', '#1a1f21', '-flatten', '-resize', `${TILE}x${TILE}`, '-quality', '82', join(dir, `${ty}.jpg`)])
        count++
      }
    }
  }
  return count
}

// ---------- GPX ----------

function readGpx(file) {
  const xml = readFileSync(join(gpxDir, file), 'utf8')
  const re = /<trkpt lat="([-\d.]+)" lon="([-\d.]+)">\s*<ele>([-\d.]+)<\/ele>\s*<time>([^<]+)<\/time>[\s\S]*?<gpxdata:distance>([\d.]+)/g
  const raw = []
  for (let m; (m = re.exec(xml)); ) raw.push({ lat: +m[1], lon: +m[2], ele: +m[3], t: Date.parse(m[4]) / 1000, d: +m[5] })

  // Ascent and descent with a 3 m dead band, so sensor noise does not count.
  let up = 0, down = 0, ref = raw[0].ele
  for (const p of raw) {
    if (p.ele - ref >= 3) { up += p.ele - ref; ref = p.ele }
    else if (ref - p.ele >= 3) { down += ref - p.ele; ref = p.ele }
  }

  // Thin the track: one point per 10 m, then drop points that add no shape.
  const k = 111320 * Math.cos((raw[0].lat * Math.PI) / 180)
  let last = -Infinity
  const spaced = raw.filter((p, i) => (i === raw.length - 1 || p.d - last >= 10) && ((last = p.d), true))
  const pts = simplify(spaced.map((p) => [p.lon * k, p.lat * 111320, p]), 2.5).map((q) => q[2])

  const t0 = raw[0].t, t1 = raw[raw.length - 1].t
  const clock = (t) => {
    const s = (t + NPT_OFFSET) % 86400
    return String(Math.floor(s / 3600)).padStart(2, '0') + ':' + String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  }
  const eles = raw.map((p) => p.ele)
  return {
    // Flat rows: lon, lat, altitude (m), distance (m), seconds from the start.
    pts: pts.map((p) => [round(p.lon, 5), round(p.lat, 5), Math.round(p.ele), Math.round(p.d), Math.round(p.t - t0)]),
    km: round(raw[raw.length - 1].d / 1000, 1),
    up: Math.round(up), down: Math.round(down),
    min: Math.min(...eles), max: Math.max(...eles),
    start: clock(t0), end: clock(t1), hours: round((t1 - t0) / 3600, 1),
  }
}

// The point at a fraction of the track distance.
function trackAt(track, t) {
  const pts = track.pts, total = pts[pts.length - 1][3], d = clamp(t) * total
  let i = 1
  while (i < pts.length - 1 && pts[i][3] < d) i++
  const a = pts[i - 1], b = pts[i], f = b[3] === a[3] ? 0 : (d - a[3]) / (b[3] - a[3])
  return { lon: round(lerp(a[0], b[0], f), 5), lat: round(lerp(a[1], b[1], f), 5), ele: Math.round(lerp(a[2], b[2], f)) }
}

// ---------- Build ----------

const wide = await loadRegion('wide', 12, [83.2, 28.02, 84.2, 28.82])
const trek = await loadRegion('trek', 14, [83.645, 28.365, 83.825, 28.49])
for (const theme of ['light', 'dark']) {
  paintRelief(wide, theme, join(OUT, 'img', `relief-wide-${theme}.jpg`), 500, 2)
  paintRelief(trek, theme, join(OUT, 'img', `relief-trek-${theme}.jpg`), 100, 5)
}

if (!process.argv.includes('--no-tiles')) {
  const n = writeTiles(wide, join(OUT, 'img/relief-wide-dark.jpg'), 9) + writeTiles(trek, join(OUT, 'img/relief-trek-dark.jpg'), 13)
  console.log(n, 'map tiles')
}

const regionOut = (r) => ({ w: r.w, h: r.h, mx0: r.mx0, my0: r.my0, mx1: r.mx1, my1: r.my1, metresPerPx: round(r.metresPerPx, 2) })

// Peaks: start from a known position, then move to the highest cell nearby.
const peaks = [
  ['Dhaulagiri', 83.4931, 28.6967, 8167], ['Annapurna I', 83.8203, 28.5961, 8091],
  ['Annapurna South', 83.8064, 28.5183, 7219],
  ['Machapuchare', 83.9492, 28.495, 6993], ['Nilgiri South', 83.716, 28.654, 6839],
].map(([name, lon, lat, official]) => {
  const [cx, cy] = regionXY(wide, lon, lat).map(Math.round)
  let best = -1, bx = cx, by = cy
  const rad = Math.round(2500 / wide.metresPerPx)
  for (let y = cy - rad; y <= cy + rad; y++) for (let x = cx - rad; x <= cx + rad; x++) {
    if (x < 0 || y < 0 || x >= wide.w || y >= wide.h) continue
    const e = wide.ele[y * wide.w + x]
    if (e > best) { best = e; bx = x; by = y }
  }
  const mx = wide.mx0 + ((bx + 0.5) / wide.w) * (wide.mx1 - wide.mx0), my = wide.my0 + ((by + 0.5) / wide.h) * (wide.my1 - wide.my0)
  return { name, lon: round(mx * 360 - 180, 4), lat: round((Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI, 4), ele: official, demEle: Math.round(best) }
})

const sizes = {}
const identify = execFileSync('magick', ['identify', '-format', '%t %w %h\n', join(OUT, 'img/s/*.jpg')], { encoding: 'utf8' })
for (const line of identify.trim().split('\n')) { const [id, w, h] = line.split(' '); sizes[id] = [+w, +h] }

const days = C.DAYS.map((day) => {
  const tracks = {}
  for (const key in day.gpx || {}) tracks[key] = readGpx(day.gpx[key])
  const photos = day.photos.map(([id, where, t, alt, caption]) => {
    if (!sizes[id]) throw new Error(`No image for ${id}`)
    const onTrack = where === 'main' || where === 'eve'
    const pos = onTrack ? trackAt(tracks[where], t) : { lon: C.FIXED[where][0], lat: C.FIXED[where][1], ele: C.FIXED[where][2] }
    return { id, w: sizes[id][0], h: sizes[id][1], track: onTrack ? where : null, t: onTrack ? t : null, ...pos, alt, caption: caption || '' }
  })
  const listed = new Set(day.blocks.flatMap((b) => b.photos || []))
  for (const p of photos) if (!listed.has(p.id)) throw new Error(`Day ${day.n}: ${p.id} is in no block`)
  for (const id of listed) if (!photos.some((p) => p.id === id)) throw new Error(`Day ${day.n}: ${id} has no place`)
  const { gpx, photos: _, ...rest } = day
  return { ...rest, tracks, photos }
})

const first = (d, key = 'main') => days[d].tracks[key].pts[0]
const last = (d, key = 'main') => days[d].tracks[key].pts.at(-1)
const place = (name, p, note) => ({ name, lon: p[0], lat: p[1], ele: p[2], note: note || '' })
const places = [
  { name: 'Pokhara', lon: 83.9856, lat: 28.2096, ele: 822, note: 'Day 0 and day 6' },
  place('Ghandruk', first(1), 'Road head'),
  place('Tadapani', last(1), 'Night 1'),
  place('Dobato', last(2), 'Night 2'),
  place('Chistibang', last(3), 'Night 3'),
  place('Khopra Ridge', last(4), 'Night 4'),
  place('Swanta', last(5), 'Night 5'),
  place('Ghara', last(6), 'Road head'),
]
const viewpoint = days[2].tracks.eve.pts.reduce((a, b) => (b[2] > a[2] ? b : a))
places.push(place('Muldai viewpoint', viewpoint, 'Sunset, day 2'))

const data = {
  title: C.TITLE, author: C.AUTHOR, dates: C.DATES, intro: C.INTRO, outro: C.OUTRO, credit: C.CREDIT,
  regions: { wide: regionOut(wide), trek: regionOut(trek) },
  kathmandu: { lon: 85.3591, lat: 27.6966 },
  // Jeep rides. There is no GPS track, so each page draws a plain dashed line.
  transfers: [
    { day: 1, from: [83.9856, 28.2096], to: first(1).slice(0, 2) },
    { day: 6, from: last(6).slice(0, 2), to: [83.9856, 28.2096] },
  ],
  places, peaks, days,
}

for (const p of peaks) console.log('peak', p.name, p.ele, 'm, terrain data says', p.demEle)
for (const d of days) for (const k in d.tracks) { const t = d.tracks[k]; console.log(`day ${d.n} ${k}: ${t.pts.length} pts, ${t.km} km, +${t.up} −${t.down} m, ${t.start}–${t.end}`) }
const js = '/* Built by scripts/khopra/build-data.mjs. Do not edit by hand. */\nwindow.KHOPRA = ' + JSON.stringify(data) + ';\n'
writeFileSync(join(OUT, 'data.js'), js)
console.log('data.js', Math.round(js.length / 1024), 'KB')
