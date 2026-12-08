// Small lakes (OpenStreetMap water polygons, prepared by scripts/build_lakes.py) in cells that are
// fetched only when on screen: "m" = lakes ≥ 5 km² from country scale, "d" = lakes ≥ 0.25 km² when
// zoomed in. Natural Earth's big lakes are drawn by the map as before; these come on top.

const BASE = "data/lakes/";
export const LAKES_MID_Z = 5.5, LAKES_DETAIL_Z = 8.3, LAKES_NAME_Z = 10;
// lakes appear by size: only the bigger ones from afar, smaller ones as you come closer (km²)
export const LAKE_CLASSES = [100, 25, 5, 1, 0.25];
export const lakeMin = (z) => (z < 6.5 ? 100 : z < 7.5 ? 25 : z < 8.5 ? 5 : z < 9.5 ? 1 : 0.25);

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
      let a = 0;
      for (let i = 0; i < o.length; i += 2) {
        if (o[i] < b[0]) b[0] = o[i]; if (o[i] > b[2]) b[2] = o[i];
        if (o[i + 1] < b[1]) b[1] = o[i + 1]; if (o[i + 1] > b[3]) b[3] = o[i + 1];
        const j = (i + 2) % o.length; a += o[i] * o[j + 1] - o[j] * o[i + 1];
      }
      const km2 = (Math.abs(a) / 2) * 111.32 * 110.57 * Math.cos(((b[1] + b[3]) / 2) * Math.PI / 180);
      return { b, rings, cls: LAKE_CLASSES.find((c) => km2 >= c) ?? 0.25 };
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
  // ---- lake names (OpenStreetMap via Photon), asked for only when zoomed far in and the view settles
  const named = new Map(), nq = { key: "", timer: 0, ctrl: null };
  function askNames(lon, lat, km) {
    const r = Math.max(1, Math.min(15, km)), g = r / 111;
    const key = `${Math.round(lon / g)}|${Math.round(lat / g)}|${Math.round(Math.log2(r))}`;
    if (key === nq.key) return;
    nq.key = key; clearTimeout(nq.timer);
    nq.timer = setTimeout(async () => {
      nq.ctrl?.abort(); const c = (nq.ctrl = new AbortController()), to = setTimeout(() => c.abort(), 8000);
      try {
        const qs = new URLSearchParams({ lat: lat.toFixed(4), lon: lon.toFixed(4), radius: r.toFixed(1), limit: "40", lang: "en" });
        for (const t of ["natural:water", "landuse:reservoir"]) qs.append("osm_tag", t);
        const res = await fetch("https://photon.komoot.io/reverse?" + qs, { signal: c.signal });
        if (!res.ok) throw new Error(res.status);
        for (const f of (await res.json()).features || []) {
          const [x, y] = f.geometry?.coordinates || [], name = f.properties?.name;
          if (!name || x == null || !/[A-Za-z]/.test(name)) continue;
          named.set(`${name}|${x.toFixed(3)}|${y.toFixed(3)}`, { name, lon: x, lat: y });
        }
        if (named.size > 500) for (const k of [...named.keys()].slice(0, named.size - 500)) named.delete(k);
        onUpdate();
      } catch { if (nq.key === key) nq.key = ""; }
      finally { clearTimeout(to); }
    }, 450);
  }
  /** Named lakes in the view (only at LAKES_NAME_Z and closer). */
  function names({ bbox, z }) {
    if (z < LAKES_NAME_Z) return [];
    askNames((bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2, ((bbox[3] - bbox[1]) * 111) / 2 * 1.2);
    const out = [];
    for (const n of named.values()) if (hits([n.lon, n.lat, n.lon, n.lat], bbox)) out.push(n);
    return out;
  }
  // the loaded lake shape a named point belongs to (inside it, or right next to it), or null
  function inside(r, x, y) {
    let c = false;
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2)
      if ((r[i + 1] > y) !== (r[j + 1] > y) && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) c = !c;
    return c;
  }
  function findLake(lon, lat) {
    let best = null, near = null, nd = 0.004;
    for (const c of cells.values()) {
      if (c.state !== "ok" || c.k[0] !== "d") continue;
      for (const p of c.polys) {
        const b = p.b;
        if (lon < b[0] - nd || lon > b[2] + nd || lat < b[1] - nd || lat > b[3] + nd) continue;
        if (lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3] && inside(p.rings[0], lon, lat)) {
          if (!best || (b[2] - b[0]) * (b[3] - b[1]) < (best.b[2] - best.b[0]) * (best.b[3] - best.b[1])) best = p;
        } else if (!near) near = p;
      }
    }
    return best || near;
  }
  return { visible, hits, names, findLake };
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

// Lakes and reservoirs by name (OpenStreetMap via Photon), nearest to (lon, lat) first.
export async function searchLakes(q, lon, lat, signal) {
  const qs = new URLSearchParams({ q, limit: "6", lang: "en", lat: lat.toFixed(3), lon: lon.toFixed(3) });
  for (const t of ["natural:water", "landuse:reservoir"]) qs.append("osm_tag", t);
  const res = await fetch("https://photon.komoot.io/api/?" + qs, { signal });
  if (!res.ok) throw new Error(res.status);
  return ((await res.json()).features || []).filter((f) => f.properties?.name && f.geometry?.coordinates).map((f) => ({
    name: f.properties.name, kind: f.properties.osm_value === "reservoir" || f.properties.water === "reservoir" ? "reservoir" : "lake",
    lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1],
    country: f.properties.country || "", sub: [f.properties.state, f.properties.country].filter(Boolean).join(", "), source: "osm",
    zoom: LAKES_NAME_Z + 0.6,                                    // close enough for its name to show
  }));
}
