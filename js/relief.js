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
    t.e = e; t.raw = raw; t.state = "ok";
    t.spots = spots(raw, t);
    trim();
  }
  // Summits found in the data: the highest point of each 64-px block that is also the highest
  // within ~25 px around it. Used to label heights where no named peak is known.
  function spots(raw, t) {
    const out = [];
    for (let by = 0; by < 256; by += 64) for (let bx = 0; bx < 256; bx += 64) {
      let m = -1e9, mi = 0;
      for (let y = by; y < by + 64; y++) for (let x = bx; x < bx + 64; x++) { const v = raw[y * 256 + x]; if (v > m) { m = v; mi = y * 256 + x; } }
      if (m < 300) continue;
      const cx = mi % 256, cy = (mi / 256) | 0;
      let top = true;
      for (let y = Math.max(0, cy - 25); y <= Math.min(255, cy + 25) && top; y++)
        for (let x = Math.max(0, cx - 25); x <= Math.min(255, cx + 25); x++) if (raw[y * 256 + x] > m) { top = false; break; }
      // a maximum on the tile edge may just be a slope rising into the next tile
      if (top && cx > 2 && cy > 2 && cx < 253 && cy < 253)
        out.push({ lon: lonOf(t.x + (cx + 0.5) / 256, t.z), lat: latOf(t.y + (cy + 0.5) / 256, t.z), ele: Math.round(m) });
    }
    return out;
  }
  // Summit height near a point: the highest raw sample within ±2 px in the most detailed loaded
  // tile — only from detailed data (z ≥ 10, ≤150 m per sample), where it's close to the truth.
  function summitAt(lon, lat) {
    for (let z = MAX_Z; z >= 10; z--) {
      const fx = tx(lon, z), fy = ty(lat, z), t = cache.get(`${z}/${Math.floor(fx)}/${Math.floor(fy)}`);
      if (t?.state !== "ok") continue;
      const cx = Math.floor((fx - Math.floor(fx)) * 256), cy = Math.floor((fy - Math.floor(fy)) * 256);
      let m = -1e9;
      for (let y = Math.max(0, cy - 2); y <= Math.min(255, cy + 2); y++)
        for (let x = Math.max(0, cx - 2); x <= Math.min(255, cx + 2); x++) m = Math.max(m, t.raw[y * 256 + x]);
      return m > 0 ? Math.round(m) : null;
    }
    return null;
  }
  // rough height (any loaded detail) — only to rank peaks, never shown
  function roughAt(lon, lat) {
    for (let z = MAX_Z; z >= 1; z--) {
      const fx = tx(lon, z), fy = ty(lat, z), t = cache.get(`${z}/${Math.floor(fx)}/${Math.floor(fy)}`);
      if (t?.state !== "ok") continue;
      const cx = Math.floor((fx - Math.floor(fx)) * 256), cy = Math.floor((fy - Math.floor(fy)) * 256);
      let m = -1e9;
      for (let y = Math.max(0, cy - 1); y <= Math.min(255, cy + 1); y++)
        for (let x = Math.max(0, cx - 1); x <= Math.min(255, cx + 1); x++) m = Math.max(m, t.raw[y * 256 + x]);
      return m;
    }
    return 0;
  }

  // ---------- named peaks (OpenStreetMap via Photon), fetched when the view settles ----------
  const named = new Map();          // "name|lon|lat" -> { name, lon, lat }
  const peakQ = { key: "", timer: 0, ctrl: null };
  function askPeaks(lon, lat, km) {
    const r = Math.max(3, Math.min(60, km)), g = r / 111;
    const key = `${Math.round(lon / g)}|${Math.round(lat / g)}|${Math.round(Math.log2(r))}`;
    if (key === peakQ.key) return;
    peakQ.key = key; clearTimeout(peakQ.timer);
    peakQ.timer = setTimeout(async () => {
      peakQ.ctrl?.abort(); const c = (peakQ.ctrl = new AbortController());
      const to = setTimeout(() => c.abort(), 8000);
      try {
        const qs = new URLSearchParams({ lat: lat.toFixed(4), lon: lon.toFixed(4), radius: r.toFixed(1), limit: "50", lang: "en" });
        qs.append("osm_tag", "natural:peak"); qs.append("osm_tag", "natural:volcano");
        const res = await fetch("https://photon.komoot.io/reverse?" + qs, { signal: c.signal });
        if (!res.ok) throw new Error(res.status);
        for (const f of (await res.json()).features || []) {
          const [x, y] = f.geometry?.coordinates || [], name = f.properties?.name;
          if (!name || x == null || /^\d/.test(name) || !/[A-Za-z]/.test(name)) continue;
          named.set(`${name}|${x.toFixed(3)}|${y.toFixed(3)}`, { name, lon: x, lat: y });
        }
        if (named.size > 600) for (const k of [...named.keys()].slice(0, named.size - 600)) named.delete(k);
        poke();
      } catch { if (peakQ.key === key) peakQ.key = ""; }   // let it try again on the next move
      finally { clearTimeout(to); }
    }, 400);
  }
  /** Peaks to label in the view: named ones (with heights from the data) and unnamed summits. */
  function peaks({ bbox, kmPerPx, lat, viewKm }) {
    const inView = (p) => {
      const lon = ((p.lon - bbox[0]) % 360 + 360) % 360 + bbox[0];
      return lon <= bbox[2] && p.lat >= bbox[1] && p.lat <= bbox[3];
    };
    const cLon = (bbox[0] + bbox[2]) / 2, cLat = (bbox[1] + bbox[3]) / 2;
    askPeaks(cLon, cLat, viewKm / 2);
    const out = [];
    for (const p of named.values()) if (inView(p)) out.push({ ...p, ele: summitAt(p.lon, p.lat), h: roughAt(p.lon, p.lat) });
    // unnamed summits from the tiles at the current detail, unless a named peak is close
    const z = tileZoom(kmPerPx, lat), near = 12 * kmPerPx;          // ~12 px
    if (z < 10) return out;                                          // coarse data: heights would be too low
    const kx = Math.cos(lat * RAD) * 111.32;
    for (const t of cache.values()) {
      if (t.z !== z || t.state !== "ok" || !t.spots) continue;
      for (const s of t.spots) {
        if (!inView(s)) continue;
        if (out.some((p) => Math.hypot((p.lon - s.lon) * kx, (p.lat - s.lat) * 111) < Math.max(near, 0.8))) continue;
        out.push({ name: "", ...s, h: s.ele });
      }
    }
    return out;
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
    const e = t.e, minor = [], major = [], majorL = [];
    // cells covering the piece, a sample over its edges rather than short of them (no gaps when an
    // ancestor's piece stands in next to loaded tiles)
    let i0 = 0, j0 = 0, i1 = 257, j1 = 257;
    while (i0 < 257 && POS[i0 + 1] <= sx0 + 1e-6) i0++;
    while (j0 < 257 && POS[j0 + 1] <= sy0 + 1e-6) j0++;
    while (i1 > 0 && POS[i1 - 1] >= sx1 - 1e-6) i1--;
    while (j1 > 0 && POS[j1 - 1] >= sy1 - 1e-6) j1--;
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
        const isMajor = L % (step * 5) === 0, out = isMajor ? major : minor;
        const n0 = major.length;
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
        if (isMajor) for (let q = n0; q < major.length; q += 4) majorL.push(L);
      }
    }
    s = { minor: new Float32Array(minor), major: new Float32Array(major), majorL: new Float32Array(majorL), step, chains: chain(major, majorL), src: [t, i0, j0, i1, j1] };
    t.sets.set(key, s);
    return s;
  }

  // Elevation bands for a contour set: for each level L, the area at or above L as polygons
  // (lon/lat; each polygon = [n, lon1, lat1, … lonN, latN]). Whole cells are merged into row runs.
  function bands(set) {
    if (set.bands) return set.bands;
    const [t, i0, j0, i1, j1] = set.src, e = t.e, step = set.step, zz = t.z;
    const lonC = new Float64Array(258), latR = new Float64Array(258);
    for (let i = 0; i < 258; i++) { lonC[i] = lonOf(t.x + POS[i] / 256, zz); latR[i] = latOf(t.y + POS[i] / 256, zz); }
    let top = 0;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) top = Math.max(top, e[j * 258 + i]);
    const out = [];
    for (let L = step; L <= top; L += step) {
      const poly = [];
      for (let j = j0; j < j1; j++) {
        const la0 = latR[j], la1 = latR[j + 1];
        let run = -1;
        const flush = (iEnd) => { if (run >= 0) { poly.push(4, lonC[run], la0, lonC[iEnd], la0, lonC[iEnd], la1, lonC[run], la1); run = -1; } };
        for (let i = i0; i < i1; i++) {
          const a = e[j * 258 + i], b = e[j * 258 + i + 1], c = e[(j + 1) * 258 + i + 1], d = e[(j + 1) * 258 + i];
          if (a >= L && b >= L && c >= L && d >= L) { if (run < 0) run = i; continue; }
          flush(i);
          if (a < L && b < L && c < L && d < L) continue;
          // walk the cell's edge: corners at/above L, and the points where the edge crosses L
          const lo0 = lonC[i], lo1 = lonC[i + 1], pts = [];
          const cross = (p, q, x0, y0, x1, y1) => { const f = (L - p) / (q - p); pts.push(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f); };
          if (a >= L) pts.push(lo0, la0);
          if ((a >= L) !== (b >= L)) cross(a, b, lo0, la0, lo1, la0);
          if (b >= L) pts.push(lo1, la0);
          if ((b >= L) !== (c >= L)) cross(b, c, lo1, la0, lo1, la1);
          if (c >= L) pts.push(lo1, la1);
          if ((c >= L) !== (d >= L)) cross(c, d, lo1, la1, lo0, la1);
          if (d >= L) pts.push(lo0, la1);
          if ((d >= L) !== (a >= L)) cross(d, a, lo0, la1, lo0, la0);
          poly.push(pts.length / 2, ...pts);
        }
        flush(i1);
      }
      if (poly.length) out.push({ L, poly: new Float32Array(poly) });
    }
    set.box = [lonC[i0], latR[j0], lonC[i1], latR[j1]];            // west, north, east, south
    return (set.bands = out);
  }

  // Join the bolder lines' segments into polylines (cells share exact edge points), for label placement.
  function chain(seg, lev) {
    const n = seg.length / 4, key = (x, y) => x.toFixed(7) + "," + y.toFixed(7), ends = new Map();
    for (let s = 0; s < n; s++) for (let e = 0; e < 2; e++) {
      const k = key(seg[4 * s + 2 * e], seg[4 * s + 2 * e + 1]);
      let l = ends.get(k); if (!l) ends.set(k, (l = [])); l.push(s * 2 + e);
    }
    const used = new Uint8Array(n), out = [];
    for (let s = 0; s < n; s++) {
      if (used[s]) continue;
      used[s] = 1;
      const fwd = [seg[4 * s + 2], seg[4 * s + 3]], back = [seg[4 * s], seg[4 * s + 1]];
      for (const [dir, arr] of [[1, fwd], [0, back]]) {
        let cur = s, ce = dir;
        for (;;) {
          const l = ends.get(key(seg[4 * cur + 2 * ce], seg[4 * cur + 2 * ce + 1])) || [];
          const nx = l.find((v) => !used[v >> 1] && lev[v >> 1] === lev[s]);
          if (nx === undefined) break;
          const si = nx >> 1, oe = 1 - (nx & 1);
          used[si] = 1; arr.push(seg[4 * si + 2 * oe], seg[4 * si + 2 * oe + 1]);
          cur = si; ce = oe;
        }
      }
      const pts = [];
      for (let i = back.length - 2; i >= 0; i -= 2) pts.push(back[i], back[i + 1]);
      pts.push(...fwd);
      if (pts.length >= 8) out.push({ L: lev[s], pts: new Float32Array(pts) });
    }
    return out;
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

  return { sets, peaks, bands };
}
