// Small lakes (OpenStreetMap water polygons, prepared by scripts/build_lakes.py) in cells that are
// fetched only when on screen: "m" = lakes ≥ 5 km² from country scale, "d" = lakes ≥ 0.25 km² when
// zoomed in. Natural Earth's big lakes are drawn by the map as before; these come on top.

const BASE = "data/lakes/";
export const LAKES_MID_Z = 5, LAKES_DETAIL_Z = 7.5;

export function createLakes(onUpdate) {
  let index = null, asked = false, active = 0, notify = 0;
  const cells = new Map();              // "m/key" -> { state, polys, used }
  let queue = [], tick = 0;

  function loadIndex() {
    if (asked) return;
    asked = true;
    fetch(BASE + "index.json").then((r) => r.json()).then((j) => { index = j; onUpdate(); }).catch(() => { asked = false; });
  }
  // polygon = { b: [x0, y0, x1, y1], rings: [Float32Array lon,lat,…] }
  function decode(j) {
    const q = j.q;
    return j.p.map((poly) => {
      const b = [180, 90, -180, -90];
      const rings = poly.map((r) => {
        const a = new Float32Array(r.length);
        let x = 0, y = 0;
        for (let i = 0; i < r.length; i += 2) {
          x = i ? x + r[i] : r[i]; y = i ? y + r[i + 1] : r[i + 1];
          a[i] = x * q; a[i + 1] = y * q;
        }
        return a;
      });
      const o = rings[0];
      for (let i = 0; i < o.length; i += 2) {
        if (o[i] < b[0]) b[0] = o[i]; if (o[i] > b[2]) b[2] = o[i];
        if (o[i + 1] < b[1]) b[1] = o[i + 1]; if (o[i + 1] > b[3]) b[3] = o[i + 1];
      }
      return { b, rings };
    });
  }
  // lakes grouped into small squares (by the centre of each lake's box); the globe draws a square at a
  // time with one affine transform, which is exact enough at that size
  function bucket(polys, size) {
    const m = new Map();
    for (const p of polys) {
      const k = `${Math.floor((p.b[0] + p.b[2]) / 2 / size)}|${Math.floor((p.b[1] + p.b[3]) / 2 / size)}`;
      let g = m.get(k);
      if (!g) m.set(k, (g = { box: [180, 90, -180, -90], polys: [], size }));
      g.polys.push(p);
      g.box = [Math.min(g.box[0], p.b[0]), Math.min(g.box[1], p.b[1]), Math.max(g.box[2], p.b[2]), Math.max(g.box[3], p.b[3])];
    }
    return [...m.values()];
  }
  function pump() {
    queue = queue.filter((c) => c.state === "queued" && c.used >= tick - 1);
    for (const [k, c] of cells) if (c.state === "queued" && c.used < tick - 1) cells.delete(k);
    while (active < 4 && queue.length) {
      const c = queue.shift(); c.state = "loading"; active++;
      fetch(BASE + c.k + ".json").then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then((j) => { c.polys = decode(j); c.buckets = bucket(c.polys, c.k[0] === "d" ? 0.25 : 1); c.state = "ok"; })
        .catch(() => { c.state = "none"; })
        .finally(() => { active--; pump(); if (!notify) notify = setTimeout(() => { notify = 0; onUpdate(); }, 120); });
    }
    // keep memory bounded: forget the least recently used detail cells
    const ok = [...cells.values()].filter((c) => c.state === "ok");
    if (ok.length > 60) { ok.sort((a, b) => a.used - b.used); for (const c of ok.slice(0, ok.length - 60)) cells.delete(c.k); }
  }
  // lon ranges may run past ±180 on the globe
  const hits = (b, v) => {
    for (const s of [0, -360, 360]) if (b[0] + s <= v[2] && b[2] + s >= v[0] && b[1] <= v[3] && b[3] >= v[1]) return true;
    return false;
  };

  /** Loaded cells to draw for the view; asks for the missing ones (nearest first). */
  function visible({ bbox, z }) {
    if (z < LAKES_MID_Z) return [];
    loadIndex();
    if (!index) return [];
    tick++;
    const levels = z >= LAKES_DETAIL_Z ? ["d", "m"] : ["m"];
    const out = [], cx = (bbox[0] + bbox[2]) / 2, cy = (bbox[1] + bbox[3]) / 2;
    let missing = false;
    const lv = levels[0], want = [];
    for (const [key, b] of Object.entries(index[lv] || {})) {
      if (!hits(b, bbox)) continue;
      const k = `${lv}/${key}`;
      let c = cells.get(k);
      if (!c) { c = { k, state: "queued", used: tick, d: Math.hypot((b[0] + b[2]) / 2 - cx, (b[1] + b[3]) / 2 - cy) }; cells.set(k, c); want.push(c); }
      c.used = tick;
      if (c.state === "ok") out.push(c); else missing = true;
    }
    queue.push(...want.sort((a, b) => a.d - b.d));
    // while detail cells load, coarse cells already in memory stand in
    if (missing && levels.length > 1)
      for (const [key, b] of Object.entries(index.m || {})) {
        const c = cells.get(`m/${key}`);
        if (c?.state === "ok" && hits(b, bbox)) { c.used = tick; out.push(c); }
      }
    pump();
    return out;
  }
  return { visible, hits };
}

// Add a ring to a path as a smooth closed curve: the source shores are simplified and angular,
// so corners are rounded with quadratic curves through the midpoints of the sides.
export function smoothRing(P, r, xy) {
  const n = r.length / 2;
  if (n < 3) return;
  const pt = (i) => xy(r[(i % n) * 2], r[(i % n) * 2 + 1]);
  let a = pt(0), b = pt(1);
  P.moveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  for (let i = 1; i <= n; i++) {
    const c = pt(i + 1);
    P.quadraticCurveTo(b[0], b[1], (b[0] + c[0]) / 2, (b[1] + c[1]) / 2);
    b = c;
  }
  P.closePath();
}
