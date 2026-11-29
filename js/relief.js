// Relief as contour lines (like a topographic map), traced in the browser from open elevation
// tiles (Terrarium PNGs from the Terrain Tiles dataset on AWS Open Data: SRTM, GMTED, ETOPO1 and
// others, via Mapzen). Lines are vectors, so they stay crisp at any zoom; the elevation data can
// therefore be coarser than the screen, which keeps downloads small.

const TILE = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const MAX_Z = 12, MAX_TILES = 80, CONCURRENT = 6;
const RAD = Math.PI / 180;
export const RELIEF_MIN_ZOOM = 5;          // contours start at about country scale

const lonOf = (x, z) => (x / 2 ** z) * 360 - 180;
const latOf = (y, z) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) / RAD;
const tx = (lon, z) => ((lon + 180) / 360) * 2 ** z;
const ty = (lat, z) => {
  const s = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * RAD);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 2 ** z;
};
// sample positions of the padded grid: the tile edge, then pixel centres, then the other edge,
// so neighbouring tiles' lines meet at their common border
const POS = new Float32Array(258);
POS[0] = 0; for (let i = 0; i < 256; i++) POS[i + 1] = i + 0.5; POS[257] = 256;

export function createRelief(onUpdate) {
  const cache = new Map();          // "z/x/y" -> tile { e: Float32Array 258², state, used, sets }
  let queue = [], active = 0, tick = 0, notify = 0;

  function want(z, x, y, front = false) {
    const k = `${z}/${x}/${y}`;
    let t = cache.get(k);
    if (t) { t.used = tick; return t; }
    t = { state: "queued", used: tick, z, x, y, k, sets: new Map() };
    cache.set(k, t);
    front ? queue.unshift(t) : queue.push(t);
    return t;
  }
  function pump() {
    // forget tiles scrolled away (they can be asked for again later)
    for (const t of queue) if (t.used < tick - 1) cache.delete(t.k);
    queue = queue.filter((t) => t.state === "queued" && t.used >= tick - 1);
    while (active < CONCURRENT && queue.length) {
      const t = queue.shift(); t.state = "loading"; active++;
      load(t).catch(() => { t.state = "none"; }).finally(() => { active--; pump(); poke(); });
    }
  }
  function poke() {
    if (notify) return;
    notify = setTimeout(() => { notify = 0; onUpdate(); }, 150);
  }
  async function load(t) {
    const r = await fetch(TILE(t.z, t.x, t.y), { mode: "cors" });
    if (!r.ok) throw new Error(r.status);
    const bmp = await createImageBitmap(await r.blob());
    const c = document.createElement("canvas"); c.width = c.height = 256;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(bmp, 0, 0, 256, 256); bmp.close?.();
    const px = g.getImageData(0, 0, 256, 256).data;
    const raw = new Float32Array(256 * 256);
    for (let i = 0, j = 0; i < raw.length; i++, j += 4) raw[i] = px[j] * 256 + px[j + 1] + px[j + 2] / 256 - 32768;
    // light 3×3 smoothing (removes stair-steps and noise), onto the padded 258×258 grid
    const e = new Float32Array(258 * 258), at = (x, y) => raw[Math.min(255, Math.max(0, y)) * 256 + Math.min(255, Math.max(0, x))];
    for (let y = 0; y < 258; y++) for (let x = 0; x < 258; x++) {
      const sx = x - 1, sy = y - 1;
      e[y * 258 + x] = (4 * at(sx, sy) + 2 * (at(sx - 1, sy) + at(sx + 1, sy) + at(sx, sy - 1) + at(sx, sy + 1))
        + at(sx - 1, sy - 1) + at(sx + 1, sy - 1) + at(sx - 1, sy + 1) + at(sx + 1, sy + 1)) / 16;
    }
    t.e = e; t.state = "ok";
    trim();
  }
  function trim() {
    const done = [...cache.values()].filter((t) => t.state === "ok" || t.state === "none");
    if (done.length <= MAX_TILES) return;
    done.sort((a, b) => a.used - b.used);
    for (const t of done.slice(0, done.length - MAX_TILES)) cache.delete(t.k);
  }

  // Marching squares over part of a tile (sx0..sx1, sy0..sy1 in tile pixels).
  // Returns segments as lon/lat quadruples: { minor, major } Float32Arrays (major = every 5th line).
  function trace(t, step, sx0, sy0, sx1, sy1) {
    const key = `${step}|${sx0}|${sy0}|${sx1}`;
    let s = t.sets.get(key);
    if (s) return s;
    const e = t.e, minor = [], major = [];
    const i0 = POS.findIndex((p) => p >= sx0 - 1e-6), j0 = POS.findIndex((p) => p >= sy0 - 1e-6);
    let i1 = 257, j1 = 257;
    while (POS[i1] > sx1 + 1e-6) i1--;
    while (POS[j1] > sy1 + 1e-6) j1--;
    const zz = t.z, X = t.x, Y = t.y;
    const emit = (out, ax, ay, bx, by) => {
      out.push(lonOf(X + ax / 256, zz), latOf(Y + ay / 256, zz), lonOf(X + bx / 256, zz), latOf(Y + by / 256, zz));
    };
    for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) {
      const a = e[j * 258 + i], b = e[j * 258 + i + 1], c = e[(j + 1) * 258 + i + 1], d = e[(j + 1) * 258 + i];
      const lo = Math.min(a, b, c, d), hi = Math.max(a, b, c, d);
      if (hi < step) continue;
      const x0 = POS[i], x1 = POS[i + 1], y0 = POS[j], y1 = POS[j + 1];
      for (let L = Math.max(step, Math.ceil(lo / step) * step); L <= hi; L += step) {
        const idx = (a >= L ? 8 : 0) | (b >= L ? 4 : 0) | (c >= L ? 2 : 0) | (d >= L ? 1 : 0);
        if (idx === 0 || idx === 15) continue;
        const f = (p, q) => (L - p) / (q - p || 1e-9);
        const tX = x0 + (x1 - x0) * f(a, b), rY = y0 + (y1 - y0) * f(b, c);
        const bX = x0 + (x1 - x0) * f(d, c), lY = y0 + (y1 - y0) * f(a, d);
        const out = L % (step * 5) === 0 ? major : minor;
        switch (idx) {
          case 1: case 14: emit(out, x0, lY, bX, y1); break;
          case 2: case 13: emit(out, bX, y1, x1, rY); break;
          case 3: case 12: emit(out, x0, lY, x1, rY); break;
          case 4: case 11: emit(out, tX, y0, x1, rY); break;
          case 6: case 9: emit(out, tX, y0, bX, y1); break;
          case 7: case 8: emit(out, x0, lY, tX, y0); break;
          case 5: emit(out, x0, lY, tX, y0); emit(out, bX, y1, x1, rY); break;
          case 10: emit(out, tX, y0, x1, rY); emit(out, x0, lY, bX, y1); break;
        }
      }
    }
    s = { minor: new Float32Array(minor), major: new Float32Array(major), step };
    t.sets.set(key, s);
    return s;
  }

  // Contour interval for the view: lines a few px apart even on steep slopes, rounded to a nice step.
  function stepFor(kmPerPx) {
    const want = 1700 * kmPerPx;
    for (const s of [20, 50, 100, 200, 250, 500, 1000]) if (s >= want) return s;
    return 2000;
  }
  // elevation data ~1.5–3 screen px per sample: lines are interpolated, so that's plenty
  const tileZoom = (kmPerPx, lat) =>
    Math.max(1, Math.min(MAX_Z, Math.floor(Math.log2((40075 * Math.cos(lat * RAD)) / (256 * kmPerPx)) - 0.4)));

  /**
   * Contour sets covering the view. Missing tiles are covered by a loaded ancestor's piece
   * meanwhile, and requested (a coarse parent first, so something shows up quickly).
   * bbox [lon0, lat0, lon1, lat1]; kmPerPx = ground size of one CSS pixel at the centre (latitude lat).
   */
  function sets({ bbox, kmPerPx, lat }) {
    tick++;
    const step = stepFor(kmPerPx), z = tileZoom(kmPerPx, lat), n = 2 ** z;
    const x0 = Math.floor(tx(bbox[0], z)), x1 = Math.floor(tx(bbox[2], z) - 1e-9);
    const y0 = Math.max(0, Math.floor(ty(bbox[3], z))), y1 = Math.min(n - 1, Math.floor(ty(bbox[1], z)));
    const out = [];
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64) return out;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, order = [];
    for (let X = x0; X <= x1; X++) for (let Y = y0; Y <= y1; Y++) order.push([X, Y]);
    order.sort((a, b) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(b[0] - cx, b[1] - cy));
    const seen = new Set();
    for (const [X, Y] of order) {
      const xw = ((X % n) + n) % n, t = want(z, xw, Y);
      if (t.state === "ok") { out.push(trace(t, step, 0, 0, 256, 256)); continue; }
      if (z > 3) want(z - 2, xw >> 2, Y >> 2, true);                   // quick coarse preview
      for (let up = 1; up <= Math.min(z, 5); up++) {
        const s = 2 ** up, a = cache.get(`${z - up}/${Math.floor(xw / s)}/${Math.floor(Y / s)}`);
        if (a?.state !== "ok") continue;
        a.used = tick;
        const sub = 256 / s, ox = (xw - Math.floor(xw / s) * s) * sub, oy = (Y - Math.floor(Y / s) * s) * sub;
        const k = `${a.k}|${ox}|${oy}`;
        if (!seen.has(k)) { seen.add(k); out.push(trace(a, step, ox, oy, ox + sub, oy + sub)); }
        break;
      }
    }
    pump();
    return out;
  }

  return { sets };
}
