// Get the road from Pokhara to the start of the walk at Ghandruk, and save it
// for the explorations. Run this one time; the result is a small data file.
//
//   MAPBOX_TOKEN=pk.... node scripts/khopra/fetch-drive.mjs
//
// Output: dist/explorations/khopra/drive.js

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const token = process.env.MAPBOX_TOKEN
if (!token) throw new Error('Set MAPBOX_TOKEN')
const OUT = join(dirname(fileURLToPath(import.meta.url)), '../../dist/explorations/khopra')

// The walk starts at the first point of the day 1 track.
const data = JSON.parse(readFileSync(join(OUT, 'data.js'), 'utf8').replace(/^[^=]*=\s*/, '').replace(/;\s*$/, ''))
const start = data.days[1].tracks.main.pts[0]
const from = [83.9856, 28.2096] // Pokhara

const url = `https://api.mapbox.com/directions/v5/mapbox/driving/${from.join(',')};${start[0]},${start[1]}?geometries=geojson&overview=full&access_token=${token}`
const res = await (await fetch(url)).json()
if (res.code !== 'Ok') throw new Error(res.message || res.code)
const route = res.routes[0]

// Drop the points that add no shape (Douglas-Peucker, about 15 m).
function simplify(pts, tol) {
  const keep = new Uint8Array(pts.length)
  keep[0] = keep[pts.length - 1] = 1
  const stack = [[0, pts.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()
    const [ax, ay] = pts[a], [bx, by] = pts[b]
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1e-12
    let best = 0, bestI = -1
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * (pts[i][0] - ax) - dx * (pts[i][1] - ay)) / len
      if (d > best) { best = d; bestI = i }
    }
    if (best > tol) { keep[bestI] = 1; stack.push([a, bestI], [bestI, b]) }
  }
  return pts.filter((_, i) => keep[i])
}
const pts = simplify(route.geometry.coordinates, 0.00015).map(([lon, lat]) => [+lon.toFixed(5), +lat.toFixed(5)])
pts.push([start[0], start[1]]) // Join the road to the trail.

const out = { km: +(route.distance / 1000).toFixed(1), pts }
writeFileSync(join(OUT, 'drive.js'), '/* Built by scripts/khopra/fetch-drive.mjs. Road data: Mapbox, OpenStreetMap. */\nwindow.KHOPRA_DRIVE = ' + JSON.stringify(out) + ';\n')
console.log(`${route.geometry.coordinates.length} points -> ${pts.length}, ${out.km} km`)
