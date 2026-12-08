// Contour world map on <canvas>.
//
// Speed strategy:
//  1. Geometry is projected ONCE into "world units" and cut into spatial chunks (Path2D + bbox),
//     so a render only touches chunks that are on screen.
//  2. The heavy part (geometry + labels) is rendered into an off-screen SNAPSHOT that is
//     30% larger than the viewport. While the user drags/zooms we only scale/shift that
//     snapshot (one drawImage) and redraw pins; a crisp re-render happens when the gesture
//     ends, or mid-gesture if the snapshot gets too blurry or runs out of margin.
//  3. Label collisions use a grid hash instead of a flat list.
/* global d3, topojson */
import { RELIEF_MIN_ZOOM } from "./relief.js?v=20261208162554";
import { placeSights } from "./sights.js?v=20261208162554";
import { LAKES_MID_Z, LAKES_NAME_Z, smoothRing, lakeMin } from "./lakes.js?v=20261208162554";
export { RELIEF_MIN_ZOOM };

const W0 = 1000;                       // projected world width in world units
const CELL = 50;                       // geometry chunk size in world units
const MARGIN = 0.3;                    // snapshot margin around the viewport (fraction)
const PIN_COLORS = { visited: "#d8312b", wish: "#e8a317" };
export const COLOR_VARS = ["desk", "water", "land", "visited", "coast", "border", "admin1", "river", "grat",
  "label", "label-soft", "label-water", "label-phys", "label-halo", "landmark", "pin-label", "accent", "contour", "contour-label", "sight"];

export function createMap(canvas, { world50, labels, initialView, relief, lakes }) {
  const projection = d3.geoNaturalEarth1().fitWidth(W0, { type: "Sphere" }).precision(0.2);
  const pathGen = d3.geoPath(projection);
  const H0 = pathGen.bounds({ type: "Sphere" })[1][1];
  const P = (g) => new Path2D(pathGen(g) || "");

  const sphere = P({ type: "Sphere" });
  const grat10 = P(d3.geoGraticule().step([10, 10])());
  const grat5 = P(d3.geoGraticule().step([5, 5])());

  const base = buildLayers(world50, true);
  const countries = topojson.feature(world50, world50.objects.countries).features;
  for (const c of countries) c.bounds = d3.geoBounds(c);
  let detail = null, detailLoading = false;

  const areaByA3 = new Map();
  for (const f of countries) areaByA3.set(f.properties.a3, (areaByA3.get(f.properties.a3) || 0) + d3.geoArea(f));
  const items = buildLabelItems(labels, projection, areaByA3);
  let userLabels = [];   // places with status "label"
  let towns = null;      // PointIndex of town labels, once the gazetteer has loaded
  let pins = [];         // {id,status,name,wx,wy}
  let visited = new Set();
  let target = null;     // [wx,wy] of a search result marker
  let placed = [];       // labels drawn in the last full render (screen coords at S)
  let clusters = [];     // pin clusters from the last full render (world coords)
  let pinHits = [];      // pin hit areas from the last composite

  // ---------- canvas, snapshot, zoom ----------
  const ctx = canvas.getContext("2d");
  const snap = document.createElement("canvas");
  const sctx = snap.getContext("2d");
  let G = sctx;          // context the label/pin helpers draw into
  let W = 0, H = 0, dpr = 1, T = d3.zoomIdentity, fitK = 1, ready = false;
  let S = null;          // transform the snapshot was rendered at
  let dirty = true, interacting = false, raf = 0;
  const listeners = {};
  const widthCache = new Map();
  const emit = (n, v) => (listeners[n] || []).forEach((f) => f(v));

  const zoom = d3.zoom()
    .translateExtent([[-W0 * 0.3, -H0 * 0.3], [W0 * 1.3, H0 * 1.3]])
    .on("start", (e) => {
      interacting = true;
      if (e.sourceEvent && e.sourceEvent.type === "mousedown") canvas.classList.add("grab");
    })
    .on("end", () => { interacting = false; canvas.classList.remove("grab"); schedule(); emit("moveend"); })
    .on("zoom", (e) => { T = e.transform; schedule(); emit("move"); });
  const sel = d3.select(canvas).call(zoom).on("dblclick.zoom", null);

  function homeTransform() {
    return d3.zoomIdentity.translate((W - W0 * fitK) / 2, (H - H0 * fitK) / 2).scale(fitK);
  }
  function centerT(lon, lat, k) {
    const [wx, wy] = projection([lon, lat]);
    return d3.zoomIdentity.translate(W / 2, H / 2).scale(k).translate(-wx, -wy);
  }
  const kOfZ = (z) => (256 * 2 ** z) / W0;
  // First view: the saved one, else the user's pins, else a world map that fills the screen.
  function startTransform() {
    const v = initialView ? initialView() : null;
    const coverK = Math.max(W / W0, H / H0) * 1.15;
    if (v && v.z != null) return centerT(v.lon, v.lat, kOfZ(v.z));
    if (v && v.points && v.points.length) {
      const xy = v.points.map((p) => projection(p));
      const xs = xy.map((p) => p[0]), ys = xy.map((p) => p[1]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      let k = Math.min((W - 120) / Math.max(x1 - x0, 1e-6), (H - 220) / Math.max(y1 - y0, 1e-6));
      k = Math.max(coverK, Math.min(k, kOfZ(5)));
      const ll = projection.invert([(x0 + x1) / 2, (y0 + y1) / 2]);
      return centerT(ll[0], ll[1], k);
    }
    return centerT(30, 20, coverK);
  }

  function resize() {
    const r = canvas.getBoundingClientRect();
    W = r.width; H = r.height; dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    fitK = Math.min(W / W0, (H - 60) / H0) * 0.96;
    zoom.scaleExtent([fitK * 0.8, fitK * 5100]).extent([[0, 0], [W, H]]);   // up to ≈20 m per screen pixel
    if (!ready) { ready = true; sel.call(zoom.transform, startTransform()); }
    invalidate();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);

  // ---------- theme colours (CSS custom properties resolved through a probe) ----------
  const C = {};
  const probe = document.createElement("i");
  probe.style.display = "none"; document.body.appendChild(probe);
  function readColors() {
    for (const v of COLOR_VARS) { probe.style.color = `var(--${v})`; C[v] = getComputedStyle(probe).color; }
    invalidate();
  }
  readColors();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", readColors);
  const themeObs = new MutationObserver(readColors);
  themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });

  Promise.all([
    document.fonts.load("italic 400 13px Spectral"), document.fonts.load("600 12px 'Barlow Semi Condensed'"),
    document.fonts.load("500 12px Barlow"), document.fonts.load("400 12px Barlow"),
  ]).catch(() => {}).then(() => { widthCache.clear(); invalidate(); });

  // ---------- frame scheduling ----------
  function invalidate() { dirty = true; schedule(); }
  function schedule() { if (!raf) raf = requestAnimationFrame(frame); }
  const ez = (k = T.k) => Math.log2((k * W0) / 256);   // ≈ web-map zoom level

  function frame() {
    raf = 0;
    if (!W) return;
    const moved = !S || S.k !== T.k || S.x !== T.x || S.y !== T.y;
    if (dirty || (moved && !interacting) || (interacting && snapTooFar())) fullRender();
    composite();
    if (!detail && !detailLoading && ez() >= 3.6) emit("needDetail");
  }
  // view extent in lon/lat: invert a grid of points over the snapshot
  function viewLonLat(ox, oy, SW, SH) {
    let lo0 = 180, lo1 = -180, la0 = 90, la1 = -90;
    for (let i = 0; i <= 6; i++) for (let j = 0; j <= 6; j++) {
      const ll = projection.invert([((SW * i) / 6 - ox - T.x) / T.k, ((SH * j) / 6 - oy - T.y) / T.k]);
      if (!ll || !isFinite(ll[0]) || Math.abs(ll[0]) > 180.5 || Math.abs(ll[1]) > 90.5) continue;
      lo0 = Math.min(lo0, ll[0]); lo1 = Math.max(lo1, ll[0]); la0 = Math.min(la0, ll[1]); la1 = Math.max(la1, ll[1]);
    }
    if (lo0 > lo1) return null;
    const pad = (lo1 - lo0) / 20 + 1e-4;                      // margin in proportion to the view
    return [Math.max(-180, lo0 - pad), Math.max(-85, la0 - pad), Math.min(180, lo1 + pad), Math.min(85, la1 + pad)];
  }
  // small lakes (OpenStreetMap), Path2D per loaded cell in world units, cached
  const lakePaths = new WeakMap();
  function drawLakes(g, z, px, ox, oy, SW, SH) {
    if (!lakes || z < LAKES_MID_Z) return;
    const bbox = viewLonLat(ox, oy, SW, SH);
    if (!bbox) return;
    for (const cell of lakes.visible({ bbox, z })) {
      // one path per size class; only the classes big enough for this zoom are drawn
      let PS = lakePaths.get(cell);
      if (!PS) {
        PS = new Map();
        for (const { rings, cls } of cell.polys) {
          let P = PS.get(cls); if (!P) PS.set(cls, (P = new Path2D()));
          for (const r of rings) smoothRing(P, r, (lo, la) => projection([lo, la]));
        }
        lakePaths.set(cell, PS);
      }
      const min = lakeMin(z);
      g.fillStyle = C.water; g.strokeStyle = C.coast; g.lineWidth = 0.5 * px;
      for (const [cls, P] of PS) if (cls >= min) { g.fill(P, "evenodd"); g.stroke(P); }
    }
  }
  // relief: contour lines from elevation tiles, cached as Path2D in world units per contour set
  const contourPaths = new WeakMap();
  function segPath(arr) {
    const p = new Path2D();
    for (let i = 0; i < arr.length; i += 4) {
      const a = projection([arr[i], arr[i + 1]]), b = projection([arr[i + 2], arr[i + 3]]);
      if (a && b) { p.moveTo(a[0], a[1]); p.lineTo(b[0], b[1]); }
    }
    return p;
  }
  let reliefView = null;
  const atlasPeaks = items.filter((it) => it.st === "peak").map((it) => ({ name: it.name || it.t, lon: it.lon, lat: it.lat }));
  const atlasLakes = new Set(items.filter((it) => it.st === "lake").map((it) => it.t.toLowerCase()));
  let contourSpots = [];
  function drawContours(g, z, px, ox, oy, SW, SH, sd) {
    reliefView = null; contourSpots = [];
    if (!relief || z < RELIEF_MIN_ZOOM) return;
    let lo0 = 180, lo1 = -180, la0 = 90, la1 = -90;
    for (let i = 0; i <= 6; i++) for (let j = 0; j <= 6; j++) {
      const ll = projection.invert([((SW * i) / 6 - ox - T.x) / T.k, ((SH * j) / 6 - oy - T.y) / T.k]);
      if (!ll || !isFinite(ll[0]) || Math.abs(ll[0]) > 180.5 || Math.abs(ll[1]) > 90.5) continue;
      lo0 = Math.min(lo0, ll[0]); lo1 = Math.max(lo1, ll[0]); la0 = Math.min(la0, ll[1]); la1 = Math.max(la1, ll[1]);
    }
    if (lo0 > lo1) return;
    const pad = (lo1 - lo0) / 20 + 1e-4;                      // margin in proportion to the view
    const c = projection.invert([(W / 2 - T.x) / T.k, (H / 2 - T.y) / T.k]) || [0, 0];
    const lat = Math.max(-80, Math.min(80, c[1]));
    const a = projection([c[0], lat]), b = projection([c[0], lat + 0.05]);
    const kmPerPx = a && b ? 5.53 / (Math.hypot(a[0] - b[0], a[1] - b[1]) * T.k || 1e-9) : 50;
    const bbox = [Math.max(-180, lo0 - pad), Math.max(-85, la0 - pad), Math.min(180, lo1 + pad), Math.min(85, la1 + pad)];
    const sets = relief.sets({ kmPerPx, lat, bbox });
    reliefView = { sets, bbox, kmPerPx, lat, viewKm: Math.hypot(W, H) * kmPerPx };
    const toScreen = (lon, lat) => { const p = projection([lon, lat]); return p ? [T.k * p[0] + T.x, T.k * p[1] + T.y] : null; };
    contourSpots = contourLabelSpots(sets, toScreen, { W, H, textW });
    const screenT = () => g.setTransform(sd, 0, 0, sd, sd * ox, sd * oy);
    g.save();
    g.strokeStyle = C.contour; g.lineCap = "round"; g.lineJoin = "round";
    for (const set of sets) {
      let P = contourPaths.get(set);
      if (!P) contourPaths.set(set, (P = { minor: segPath(set.minor), major: segPath(set.major) }));
      g.globalAlpha = 0.45; g.lineWidth = 0.6 * px; g.stroke(P.minor);
      g.globalAlpha = 0.85; g.lineWidth = 0.95 * px; g.stroke(P.major);
    }
    g.restore();
    g.save(); screenT(); drawContourText(g, contourSpots, C["contour-label"]); g.restore();
  }
  function snapTooFar() {
    const s = T.k / S.k;
    if (s > 1.7 || s < 0.6) return true;
    // crossing the 1:10m switch also needs a fresh render
    if ((ez() >= 4.2) !== (ez(S.k) >= 4.2) && detail) return true;
    const sx = (x) => ((x - T.x) / T.k) * S.k + S.x + W * MARGIN;
    const sy = (y) => ((y - T.y) / T.k) * S.k + S.y + H * MARGIN;
    return sx(0) < 0 || sy(0) < 0 || sx(W) > W * (1 + 2 * MARGIN) || sy(H) > H * (1 + 2 * MARGIN);
  }

  // ---------- full render into the snapshot ----------
  function fullRender() {
    const ox = W * MARGIN, oy = H * MARGIN, SW = W + 2 * ox, SH = H + 2 * oy;
    const sd = dpr;
    const pw = Math.round(SW * sd), ph = Math.round(SH * sd);
    if (snap.width !== pw || snap.height !== ph) { snap.width = pw; snap.height = ph; }
    const g = sctx, z = ez(), px = 1 / T.k;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, pw, ph);
    g.setTransform(sd * T.k, 0, 0, sd * T.k, sd * (T.x + ox), sd * (T.y + oy));
    const view = [(-ox - T.x) / T.k, (-oy - T.y) / T.k, (SW - ox - T.x) / T.k, (SH - oy - T.y) / T.k];
    const vis = (b) => b[2] >= view[0] && b[0] <= view[2] && b[3] >= view[1] && b[1] <= view[3];
    const fill = (chunks) => { for (const c of chunks) if (vis(c.b)) g.fill(c.p); };
    const stroke = (chunks) => { for (const c of chunks) if (vis(c.b)) g.stroke(c.p); };

    g.fillStyle = C.water; g.fill(sphere);
    g.save(); g.clip(sphere);
    g.strokeStyle = C.grat; g.lineWidth = 0.8 * px; g.stroke(z > 4.6 ? grat5 : grat10);

    const L = z >= 4.2 && detail ? detail : base;
    g.fillStyle = C.land; fill(L.land);
    g.fillStyle = C.visited;
    for (const a3 of visited) { const cs = L.byA3.get(a3); if (cs) fill(cs); }
    drawContours(g, z, px, ox, oy, SW, SH, sd);

    if (z >= 3.4) {
      g.strokeStyle = C.admin1; g.lineWidth = 0.7 * px; g.setLineDash([3 * px, 2 * px]);
      stroke(base.admin1); g.setLineDash([]);
    }
    g.strokeStyle = C.river; g.lineCap = "round"; g.lineJoin = "round";
    for (const [r, chunks] of L.rivers) {
      if (r > riverMax(z)) continue;
      g.lineWidth = (r <= 2 ? 1.1 : r >= 10 ? 0.55 : 0.7) * px; stroke(chunks);
    }
    g.fillStyle = C.water; fill(L.lakes);
    g.strokeStyle = C.coast; g.lineWidth = 0.6 * px; stroke(L.lakes);
    drawLakes(g, z, px, ox, oy, SW, SH);

    g.strokeStyle = C.border; g.lineWidth = 0.9 * px;
    g.setLineDash([4 * px, 1.8 * px, 1 * px, 1.8 * px]); stroke(L.borders); g.setLineDash([]);
    g.strokeStyle = C.coast; g.lineWidth = 1 * px; stroke(L.coast);
    g.restore();
    g.strokeStyle = C.coast; g.lineWidth = 1.4 * px; g.stroke(sphere);

    // labels in screen space (offset by the margin so they also fill the margin)
    g.setTransform(sd, 0, 0, sd, sd * ox, sd * oy);
    G = g;
    const grid = new Grid();
    layoutPins(grid, z, ox, oy);
    drawLabels(grid, z, ox, oy);
    S = { k: T.k, x: T.x, y: T.y };
    dirty = false;
  }

  // ---------- composite: snapshot + live pins ----------
  function composite() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = C.desk; ctx.fillRect(0, 0, canvas.width, canvas.height);
    const s = T.k / S.k, ox = W * MARGIN, oy = H * MARGIN;
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (T.x - s * (S.x + ox)), dpr * (T.y - s * (S.y + oy)));
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(snap, 0, 0, W + 2 * ox, H + 2 * oy);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    G = ctx;
    drawTarget();
    drawPins();
  }

  // ---------- labels ----------
  function textW(font, ls, t) {
    const key = font + ls + t;
    let w = widthCache.get(key);
    if (w === undefined) { G.font = font; G.letterSpacing = ls + "px"; w = G.measureText(t).width; widthCache.set(key, w); }
    return w;
  }
  function text(t, x, y, font, color, ls = 0, align = "left") {
    G.font = font; G.letterSpacing = ls + "px"; G.textAlign = align; G.textBaseline = "middle";
    G.lineJoin = "round"; G.strokeStyle = C["label-halo"]; G.lineWidth = 3.5; G.strokeText(t, x, y);
    G.fillStyle = color; G.fillText(t, x, y);
  }

  let sights = [], sightHits = [], dots = [];
  function drawLabels(grid, z, ox, oy) {
    placed = []; dots = [];
    for (const sp of contourSpots) grid.add(sp.box);          // other labels keep clear of contour heights
    const all = userLabels.length ? userLabels.concat(items) : items;
    // capitals first, then landmark icons (they step aside if a capital is on the spot), then the rest
    for (const pass of [true, false]) {
      for (const it of all) {
        if (z < it.mz || z > it.xz || (it.st === "capital") !== pass) continue;
        const sx = T.k * it.wx + T.x, sy = T.k * it.wy + T.y;
        if (sx < -ox - 100 || sy < -oy - 20 || sx > W + ox + 100 || sy > H + oy + 20) continue;
        placeLabel(grid, z, it, sx, sy);
      }
      if (pass) sightHits = placeSights(sights, z, (lon, lat) => {
        const p = projection([lon, lat]); return p ? [T.k * p[0] + T.x, T.k * p[1] + T.y] : null;
      }, { ctx: G, grid, text, textW, C, W, H });
    }
    if (reliefView) placePeaks(reliefPeakItems(relief.peaks(reliefView), atlasPeaks), z, (lon, lat) => {
      const p = projection([lon, lat]); return p ? [T.k * p[0] + T.x, T.k * p[1] + T.y] : null;
    }, (it, sx, sy) => placeLabel(grid, z, it, sx, sy), W, H);
    if (lakes && z >= LAKES_NAME_Z) {
      const bbox = viewLonLat(ox, oy, W + 2 * ox, H + 2 * oy);
      if (bbox) placeLakeNames(lakes, { bbox, z }, z, (lon, lat) => {
        const p = projection([lon, lat]); return p ? [T.k * p[0] + T.x, T.k * p[1] + T.y] : null;
      }, (it, sx, sy) => placeLabel(grid, z, it, sx, sy), textW, atlasLakes);
    }
    // towns last, biggest first, so they never push out cities or sights
    if (towns && z >= 6.8) {
      const x0 = (-ox - 100 - T.x) / T.k, x1 = (W + ox + 100 - T.x) / T.k;
      const y0 = (-oy - 20 - T.y) / T.k, y1 = (H + oy + 20 - T.y) / T.k;
      const cand = towns.query(x0, x1, y0, y1).filter((it) => z >= it.mz).sort((a, b) => b.pop - a.pop);
      for (let i = 0; i < cand.length && i < 4000; i++) {
        const it = cand[i];
        placeLabel(grid, z, it, T.k * it.wx + T.x, T.k * it.wy + T.y);
      }
    }
  }
  function placeLabel(grid, z, it, sx, sy) {
    const s = STYLE[it.st];
    const spread = SPREAD[it.st];
    if (spread && dots.some(([dx, dy]) => (dx - sx) ** 2 + (dy - sy) ** 2 < spread * spread)) return false;   // keep towns apart
    const t = s.upper ? (it.up ||= it.t.toUpperCase()) : it.t;
    const font = (it.font || s.font)(z), ls = it.ls ?? s.ls ?? 0;
    const tw = textW(font, ls, t), th = (it.size || s.size) + 2;
    if (s.area) {
      const box = [sx - tw / 2, sy - th / 2, tw, th];
      if (!grid.free(box, 2)) return false;
      grid.add(box);
      text(t, sx, sy, font, C[s.color], ls, "center");
      placed.push({ it, sx, sy, box });
      return true;
    }
    const r = s.sym ? 4 : 0;
    let box = [sx + r + 3, sy - th / 2, tw, th], align = "left";
    const symBox = [sx - r - 1, sy - r - 1, 2 * r + 2, 2 * r + 2];
    if (!grid.free(symBox, 0)) return false;
    if (!grid.free(box, 1)) {
      box = [sx - r - 3 - tw, sy - th / 2, tw, th]; align = "right";
      if (!grid.free(box, 1)) return false;
    }
    grid.add(box); grid.add(symBox);
    drawSymbol(s.sym, sx, sy);
    text(t, align === "left" ? sx + r + 3 : sx - r - 3, sy, font, C[s.color], ls, align);
    placed.push({ it, sx, sy, box });
    if (it.st === "city" || it.st === "town" || it.st === "capital") dots.push([sx, sy]);
    return true;
  }

  function drawSymbol(sym, x, y) {
    if (!sym) return;
    const g = G;
    g.lineWidth = 1.2;
    if (sym === "dot" || sym === "cap") {
      g.fillStyle = C.label; g.beginPath(); g.arc(x, y, sym === "cap" ? 3.2 : 2.3, 0, 7); g.fill();
      if (sym === "cap") { g.strokeStyle = C.label; g.beginPath(); g.arc(x, y, 5.2, 0, 7); g.stroke(); }
    } else if (sym === "peak") {
      g.fillStyle = C["label-phys"]; g.beginPath(); g.moveTo(x, y - 4.5); g.lineTo(x + 4.5, y + 3.5); g.lineTo(x - 4.5, y + 3.5); g.closePath(); g.fill();
    } else if (sym === "mark") {
      g.fillStyle = C.landmark; g.beginPath(); g.moveTo(x, y - 5); g.lineTo(x + 5, y); g.lineTo(x, y + 5); g.lineTo(x - 5, y); g.closePath(); g.fill();
      g.strokeStyle = C["label-halo"]; g.lineWidth = 1; g.stroke();
    } else if (sym === "user") {
      g.fillStyle = C["pin-label"]; g.strokeStyle = C["label-halo"]; g.beginPath(); g.arc(x, y, 3.6, 0, 7); g.fill(); g.stroke();
    } else if (sym === "tick") {
      g.fillStyle = C["label-soft"]; g.beginPath(); g.arc(x, y, 1.8, 0, 7); g.fill();
    } else if (sym === "small") {
      g.fillStyle = C.label; g.beginPath(); g.arc(x, y, 1.7, 0, 7); g.fill();
    }
  }

  // ---------- pins ----------
  // Clustering + name placement happen in the full render (so labels avoid pins);
  // the composite redraws pins at the live transform every frame.
  function layoutPins(grid, z, ox, oy) {
    const vis = [];
    for (const p of pins) {
      const sx = T.k * p.wx + T.x, sy = T.k * p.wy + T.y;
      if (sx < -ox - 40 || sy < -oy - 10 || sx > W + ox + 40 || sy > H + oy + 40) continue;
      vis.push({ p, sx, sy });
    }
    vis.sort((a, b) => a.sy - b.sy);
    const cl = [];
    for (const v of vis) {
      const c = cl.find((c) => Math.abs(c.sx - v.sx) < 14 && Math.abs(c.sy - v.sy) < 14);
      if (c) c.list.push(v.p); else cl.push({ sx: v.sx, sy: v.sy, wx: v.p.wx, wy: v.p.wy, list: [v.p] });
    }
    for (const c of cl) {
      grid.add([c.sx - 4, c.sy - 28, 22, 32]);
      if (c.list.length === 1 && z >= 3) {
        const t = c.list[0].name || "";
        const tw = textW("600 13px Barlow, sans-serif", 0, t);
        const box = [c.sx + 19, c.sy - 28, tw, 16];
        if (t && grid.free(box, 1)) { grid.add(box); c.label = t; c.labelW = tw; }
      }
    }
    clusters = cl;
  }

  function drawPins() {
    pinHits = [];
    const g = G;
    for (const c of clusters) {
      const sx = T.k * c.wx + T.x, sy = T.k * c.wy + T.y;
      if (sx < -40 || sy < -10 || sx > W + 40 || sy > H + 40) continue;
      const top = c.list[0], n = c.list.length;
      if (n > 1) pushpin(sx + 6, sy + 1, PIN_COLORS[c.list[1].status] || PIN_COLORS.visited, 1.05);
      const head = pushpin(sx, sy, PIN_COLORS[top.status] || PIN_COLORS.visited, 1.2);
      if (n > 1) {
        const t = String(n);
        g.font = "600 12px Barlow, sans-serif"; g.letterSpacing = "0px";
        const w = Math.max(18, g.measureText(t).width + 10);
        g.fillStyle = C.label; roundRect(head[0] + 7, head[1] - 16, w, 18, 9); g.fill();
        g.fillStyle = C.land; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(t, head[0] + 7 + w / 2, head[1] - 7);
      } else if (c.label && !interacting) {
        text(c.label, sx + 19, sy - 20, "600 13px Barlow, sans-serif", C.label, 0, "left");
      }
      pinHits.push({ x: head[0], y: head[1], sx, sy, list: c.list, label: c.label && !interacting ? [sx + 19, sy - 28, c.labelW, 16] : null });
    }
  }

  function roundRect(x, y, w, h, r) {
    const g = G;
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }

  // a stationery push pin whose needle tip touches (x, y); returns head centre
  function pushpin(x, y, color, s) {
    const g = G, hx = x + 6 * s, hy = y - 17 * s;
    g.fillStyle = "rgba(10,25,40,.22)";
    g.beginPath(); g.ellipse(x + 9 * s, y - 1, 7 * s, 2.6 * s, -0.25, 0, 7); g.fill();
    g.strokeStyle = "#9aa3ab"; g.lineWidth = 1.6 * s; g.lineCap = "round";
    g.beginPath(); g.moveTo(x, y); g.lineTo(hx - 1.5 * s, hy + 6 * s); g.stroke();
    g.fillStyle = shade(color, -0.25);
    g.beginPath(); g.ellipse(hx - 1 * s, hy + 5.5 * s, 3.6 * s, 2.2 * s, -0.5, 0, 7); g.fill();
    const gr = g.createRadialGradient(hx - 2.6 * s, hy - 2.8 * s, 0.5, hx, hy, 8 * s);
    gr.addColorStop(0, shade(color, 0.55)); gr.addColorStop(0.35, color); gr.addColorStop(1, shade(color, -0.45));
    g.fillStyle = gr; g.beginPath(); g.arc(hx, hy, 7.2 * s, 0, 7); g.fill();
    return [hx, hy];
  }

  function drawTarget() {
    if (!target) return;
    const g = G, sx = T.k * target[0] + T.x, sy = T.k * target[1] + T.y;
    g.strokeStyle = C.accent; g.lineWidth = 2;
    g.beginPath(); g.arc(sx, sy, 11, 0, 7); g.stroke();
    g.globalAlpha = 0.35; g.beginPath(); g.arc(sx, sy, 19, 0, 7); g.stroke(); g.globalAlpha = 1;
    g.fillStyle = C.accent; g.beginPath(); g.arc(sx, sy, 2.5, 0, 7); g.fill();
  }

  // ---------- interaction ----------
  // `placed` is in screen coords of transform S; clicks happen after the gesture ends, so S === T.
  const pinAt = (x, y, r = snapRadius()) => pickPin(pinHits, placed, x, y, r);
  function nearestFeature(x, y) {
    let best = null, bd = 1e9;
    for (const p of placed) {
      if (p.it.st === "user" || p.it.st === "country" || p.it.st === "ocean") continue;
      const point = !STYLE[p.it.st].area;
      const [bx, by, bw, bh] = p.box;
      const d = point ? Math.hypot(p.sx - x, p.sy - y)
        : Math.hypot(Math.max(bx - x, 0, x - bx - bw), Math.max(by - y, 0, y - by - bh)) + 12;
      if (d < (point ? 16 : 26) && d < bd) { bd = d; best = p.it; }
    }
    return best;
  }
  function eventXY(e) { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

  canvas.addEventListener("click", (e) => {
    const [x, y] = eventXY(e);
    const hit = pinAt(x, y);
    if (hit && hit.list.length === 1) return emit("pin", hit.list[0].id);
    if (hit) return emit("cluster", { x: hit.sx, y: hit.sy, list: hit.list });   // several pins: let the app offer a list
    const ll = lonLatAt(x, y);
    if (!ll) return;
    const f = nearestFeature(x, y);
    emit("mapclick", { x, y, lon: f ? f.lon : ll[0], lat: f ? f.lat : ll[1], feature: f, rawLon: ll[0], rawLat: ll[1] });
  });
  let hoverRaf = 0, lastMove = null;
  canvas.addEventListener("mousemove", (e) => {
    lastMove = e;
    if (hoverRaf || interacting) return;
    hoverRaf = requestAnimationFrame(() => {
      hoverRaf = 0;
      const [x, y] = eventXY(lastMove);
      const hit = pinAt(x, y);
      canvas.classList.toggle("point", !!hit);
      emit("hover", hit ? { x, y, list: hit.list } : null);
    });
  });
  canvas.addEventListener("mouseleave", () => emit("hover", null));

  function lonLatAt(x, y) {
    const [wx, wy] = T.invert([x, y]);
    const ll = projection.invert([wx, wy]);
    if (!ll || !isFinite(ll[0]) || Math.abs(ll[1]) > 90) return null;
    const back = projection(ll);
    if (!back || Math.hypot(back[0] - wx, back[1] - wy) > 1) return null;   // outside the map oval
    return ll;
  }

  const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ---------- public API ----------
  return {
    on(n, f) { (listeners[n] = listeners[n] || []).push(f); },
    redraw: invalidate,
    zoomLevel: () => ez(),
    setPins(list) {
      pins = []; userLabels = [];
      for (const p of list) {
        const [wx, wy] = projection([p.lon, p.lat]);
        if (p.status === "label") userLabels.push({ t: p.name || "Unnamed", st: "user", wx, wy, mz: -9, xz: 99, lon: p.lon, lat: p.lat, place: p });
        else pins.push({ id: p.id, status: p.status, name: p.name, wx, wy });
      }
      invalidate();
    },
    setVisited(set) { visited = set; invalidate(); },
    setSights(list) { sights = list; invalidate(); },
    sightAt(x, y) { return sightHits.find(({ box: [bx, by, bw, bh] }) => x >= bx && x <= bx + bw && y >= by && y <= by + bh)?.s || null; },
    reliefUpdated() { invalidate(); },
    lakesUpdated() { invalidate(); },
    setTowns(rows, cities) {
      const cell = Math.abs(projection([1, 0])[0] - projection([0, 0])[0]);
      towns = new PointIndex(cell);
      for (const it of buildTowns(rows, cities, projection)) towns.add(it.wx, it.wy, it);
      invalidate();
    },
    setTarget(ll) { target = ll ? projection(ll) : null; schedule(); },
    screenOf(lon, lat) { const [wx, wy] = projection([lon, lat]); return [T.k * wx + T.x, T.k * wy + T.y]; },
    

// Country under a point. Simplified coastlines leave seaside towns "in the sea",
    // so if the exact point misses, probe rings of points 4–50 km around it.
    countryAt: makeCountryAt(countries),
    nearestPin(x, y, max = 70) { const h = pickPin(pinHits, placed, x, y, max); return h && h.list.length === 1 ? h.list[0].id : null; },
    maxZoom() { return ez(fitK * 5100); },
    getView() {
      const [wx, wy] = T.invert([W / 2, H / 2]);
      const ll = projection.invert([wx, wy]);
      return ll ? { lon: +ll[0].toFixed(3), lat: +ll[1].toFixed(3), z: +ez().toFixed(2) } : null;
    },
    // offsetX / offsetY: shift the target off-centre (e.g. to stay clear of an open panel)
    flyTo(lon, lat, z, offsetX = 0, offsetY = 0) {
      const [wx, wy] = projection([lon, lat]);
      const k = Math.max((256 * 2 ** z) / W0, fitK);
      const t = d3.zoomIdentity.translate(W / 2 - offsetX, H / 2 - offsetY).scale(k).translate(-wx, -wy);
      return new Promise((res) => {
        sel.transition().duration(reduceMotion() ? 0 : 1100).call(zoom.transform, t).on("end interrupt", () => res());
      });
    },
    zoomBy(f) { sel.transition().duration(reduceMotion() ? 0 : 300).call(zoom.scaleBy, f); },
    home() { sel.transition().duration(reduceMotion() ? 0 : 700).call(zoom.transform, homeTransform()); },
    setDetail(world10) { detail = buildLayers(world10, false); invalidate(); },
    markDetailLoading() { detailLoading = true; },
    // dev helpers
    bench(n = 5) {
      const t0 = performance.now();
      for (let i = 0; i < n; i++) { fullRender(); composite(); ctx.getImageData(0, 0, 1, 1); }
      return (performance.now() - t0) / n;
    },
    benchComposite(n = 20) {
      const t0 = performance.now();
      for (let i = 0; i < n; i++) { composite(); ctx.getImageData(0, 0, 1, 1); }
      return (performance.now() - t0) / n;
    },
    setZoomLevel(lon, lat, z) {
      const [wx, wy] = projection([lon, lat]); const k = (256 * 2 ** z) / W0;
      sel.call(zoom.transform, d3.zoomIdentity.translate(W / 2, H / 2).scale(k).translate(-wx, -wy));
    },
  };

  // ---------- geometry → spatial chunks ----------
  // Every polygon / line is projected once and binned into CELL×CELL world-unit cells;
  // each cell holds one Path2D plus its bounding box, so off-screen cells are skipped.
  function chunk(geoms) {
    const cells = new Map();
    for (const g of geoms) {
      const b = pathGen.bounds(g);
      if (!isFinite(b[0][0])) continue;
      const key = Math.floor((b[0][0] + b[1][0]) / 2 / CELL) + ":" + Math.floor((b[0][1] + b[1][1]) / 2 / CELL);
      let c = cells.get(key);
      if (!c) cells.set(key, (c = { p: new Path2D(), b: [Infinity, Infinity, -Infinity, -Infinity] }));
      c.p.addPath(P(g));
      c.b[0] = Math.min(c.b[0], b[0][0]); c.b[1] = Math.min(c.b[1], b[0][1]);
      c.b[2] = Math.max(c.b[2], b[1][0]); c.b[3] = Math.max(c.b[3], b[1][1]);
    }
    return [...cells.values()];
  }
  function parts(geom) {   // split Multi* geometries into single polygons / lines
    if (!geom) return [];
    if (geom.type === "MultiPolygon") return geom.coordinates.map((c) => ({ type: "Polygon", coordinates: c }));
    if (geom.type === "MultiLineString") return geom.coordinates.map((c) => ({ type: "LineString", coordinates: c }));
    if (geom.type === "GeometryCollection") return geom.geometries.flatMap(parts);
    return [geom];
  }
  function buildLayers(w, withAdmin) {
    const o = w.objects;
    const all = [], byA3Geoms = new Map();
    for (const f of topojson.feature(w, o.countries).features) {
      const ps = parts(f.geometry); all.push(...ps);
      const a3 = f.properties.a3;
      if (!byA3Geoms.has(a3)) byA3Geoms.set(a3, []);
      byA3Geoms.get(a3).push(...ps);
    }
    const byA3 = new Map();
    for (const [a3, gs] of byA3Geoms) byA3.set(a3, chunk(gs));
    const riverGeoms = new Map();
    for (const f of topojson.feature(w, o.rivers).features) {
      const r = Math.max(0, Math.round(f.properties.r ?? 6));
      if (!riverGeoms.has(r)) riverGeoms.set(r, []);
      riverGeoms.get(r).push(...parts(f.geometry));
    }
    return {
      land: chunk(all), byA3,
      coast: chunk(parts(topojson.mesh(w, o.countries, (a, b) => a === b))),
      borders: chunk(parts(topojson.mesh(w, o.countries, (a, b) => a !== b && a.properties?.a3 !== b.properties?.a3))),
      lakes: chunk(topojson.feature(w, o.lakes).features.flatMap((f) => parts(f.geometry))),
      rivers: [...riverGeoms.entries()].sort((a, b) => a[0] - b[0]).map(([r, gs]) => [r, chunk(gs)]),
      admin1: withAdmin && o.admin1 ? chunk(parts(topojson.mesh(w, o.admin1))) : [],
    };
  }
}

// Country under a point. Simplified coastlines leave seaside towns "in the sea",
// so if the exact point misses, probe rings of points 4–50 km around it.
// ---------- pin hit-testing ("snap"): shared by the flat map and the globe ----------
// Distance from a point to a drawn pin: its needle, its head and its name label.
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
// Only the pin itself (head and needle) catches taps; its name label doesn't, so a spot right
// next to a pin with a long name can still be tapped for a new place.
export function pinDistance(h, x, y) {
  return Math.min(Math.max(0, Math.hypot(h.x - x, h.y - y) - 8.6), segDist(x, y, h.sx, h.sy, h.x, h.y));
}
/** Nearest pin (or user label) within `radius` px of (x, y), else null. */
export function pickPin(hits, placed, x, y, radius) {
  let best = null, bd = radius;
  for (const h of hits) { const d = pinDistance(h, x, y); if (d <= bd) { bd = d; best = h; } }
  for (const p of placed) {
    if (p.it.st !== "user") continue;
    const d = Math.max(0, Math.hypot(p.sx - x, p.sy - y) - 3.6);
    if (d <= bd) { bd = d; best = { list: [p.it.place], sx: p.sx, sy: p.sy }; }
  }
  return best;
}
// Fingers need a bigger target than a mouse pointer.
let lastPointer = "mouse";
addEventListener("pointerdown", (e) => { lastPointer = e.pointerType || "mouse"; }, { capture: true, passive: true });
export const snapRadius = () => (lastPointer === "mouse" ? 14 : 26);

export function makeCountryAt(countries) {
  for (const c of countries) c.bounds ||= d3.geoBounds(c);
  const hit = ([x, y]) => countries.find((c) => {
    const [[bx0, by0], [bx1, by1]] = c.bounds;
    if (y < by0 - 0.01 || y > by1 + 0.01) return false;
    if (bx0 <= bx1 && (x < bx0 - 0.01 || x > bx1 + 0.01)) return false;
    return d3.geoContains(c, [x, y]);
  });
  return (lon, lat) => {
    let f = hit([lon, lat]);
    const cos = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
    for (const km of [4, 10, 25, 50]) {
      if (f) break;
      const d = km / 111;
      for (let a = 0; a < 12 && !f; a++) {
        const t = (a * Math.PI) / 6;
        f = hit([lon + (d * Math.cos(t)) / cos, lat + d * Math.sin(t)]);
      }
    }
    return f ? { a3: f.properties.a3, iso: f.properties.iso, name: f.properties.name } : null;
  };
}

// label styles: font(z) returns a canvas font string
const ser = (s) => () => `italic 400 ${s}px Spectral, Georgia, serif`;
export const STYLE = {
  ocean:   { font: ser(17), size: 17, ls: 4, color: "label-water", area: true },
  sea:     { font: ser(13), size: 13, ls: 1, color: "label-water", area: true },
  lake:    { font: ser(12), size: 12, color: "label-water", area: true },
  country: { font: (z) => `600 ${z > 4 ? 14 : 12}px 'Barlow Semi Condensed', sans-serif`, size: 13, ls: 1.6, upper: true, color: "label-soft", area: true },
  region:  { font: ser(13), size: 13, ls: 2, color: "label-phys", area: true },
  capital: { font: () => "600 13px Barlow, sans-serif", size: 13, color: "label", sym: "cap" },
  city:    { font: () => "400 12px Barlow, sans-serif", size: 12, color: "label", sym: "dot" },
  peak:    { font: () => "400 11px Barlow, sans-serif", size: 11, color: "label-phys", sym: "peak" },
  landmark:{ font: () => "500 12px Barlow, sans-serif", size: 12, color: "landmark", sym: "mark" },
  island:  { font: ser(11), size: 11, color: "label-soft", sym: "tick" },
  isle:    { font: ser(11), size: 11, color: "label-soft", area: true },   // islands: name centred, no dot
  user:    { font: () => "600 12px Barlow, sans-serif", size: 12, color: "label", sym: "user" },
  town:    { font: () => "400 11px Barlow, sans-serif", size: 11, color: "label", sym: "small" },
};

// ---- relief labels shared by both maps ----
// peak items from relief.peaks(), skipping ones the atlas already labels; highest first
export function reliefPeakItems(list, atlasPeaks) {
  const out = [];
  for (const p of list) {
    const nn = p.name.toLowerCase();
    if (atlasPeaks.some((a) => (nn && a.name.toLowerCase() === nn) || (Math.abs(a.lon - p.lon) < 0.03 && Math.abs(a.lat - p.lat) < 0.03))) continue;
    const ele = p.ele ? p.ele.toLocaleString("en-US") : "";
    const t = p.name ? (ele ? `${p.name} ${ele}` : p.name) : ele;
    if (t) out.push({ t, st: "peak", kind: "peak", name: p.name || "Summit " + ele, lon: p.lon, lat: p.lat, h: (p.h || 0) + (p.name ? 150 : 0) });
  }
  return out.sort((a, b) => b.h - a.h);
}
// Lake names: only when the lake on screen is wider than its name (and tall enough), never for the
// lakes the atlas already names.
export function placeLakeNames(lakes, view, z, toScreen, place, textW, atlasLakes) {
  if (!lakes) return;
  for (const n of lakes.names(view)) {
    if (atlasLakes.has(n.name.toLowerCase())) continue;
    const lk = lakes.findLake(n.lon, n.lat);
    if (!lk) continue;
    const a = toScreen(lk.b[0], lk.b[3]), b = toScreen(lk.b[2], lk.b[1]), p = toScreen(n.lon, n.lat);
    if (!a || !b || !p) continue;
    const w = Math.abs(b[0] - a[0]), h = Math.abs(b[1] - a[1]);
    if (w < textW(STYLE.lake.font(z), 0, n.name) * 0.8 || h < 12) continue;
    place({ t: n.name, st: "lake", kind: "lake", name: n.name, lon: n.lon, lat: n.lat }, p[0], p[1]);
  }
}
// Peaks appear gradually: only a few of the highest when zoomed out, more as you zoom in,
// and never closer than ~130 px to each other.
export function placePeaks(list, z, toScreen, place, W, H) {
  const max = z < 7 ? 0 : z < 8 ? 4 : z < 9 ? 7 : z < 10 ? 10 : z < 11 ? 14 : 20;
  const done = [];
  for (const it of list) {
    if (done.length >= max) break;
    const p = toScreen(it.lon, it.lat);
    if (!p || p[0] < 0 || p[1] < 60 || p[0] > W || p[1] > H) continue;
    if (done.some(([x, y]) => Math.hypot(x - p[0], y - p[1]) < 130)) continue;
    if (place(it, p[0], p[1])) done.push(p);
  }
}
// Contour heights are written right over the bolder lines (no halo, no gap), and only where
// the line runs straight for the whole length of the number. A few per screen, upright.
export const CONTOUR_FONT = "400 10px Barlow, sans-serif";
export function contourLabelSpots(sets, toScreen, { W, H, textW, max = 12, minDist = 190 }) {
  const out = [];
  for (const set of sets) for (const ch of set.chains || []) {
    if (out.length >= max) return out;
    const t = Math.round(ch.L).toLocaleString("en-US"), w = textW(CONTOUR_FONT, 0, t), need = w + 14;
    // screen points of the line, in runs without hidden points
    let run = [];
    const runs = [run];
    for (let i = 0; i < ch.pts.length; i += 2) {
      const p = toScreen(ch.pts[i], ch.pts[i + 1]);
      if (p) run.push(p); else if (run.length) runs.push((run = []));
    }
    for (const r of runs) {
      let len = 0;
      for (let i = 1; i < r.length; i++) len += Math.hypot(r[i][0] - r[i - 1][0], r[i][1] - r[i - 1][1]);
      if (len < need) continue;
      // slide a window of the label's length along the line; take the first straight one
      for (let i = 0, j = 0, acc = 0; i < r.length - 1; i++) {
        if (j < i) { j = i; acc = 0; }
        while (j < r.length - 1 && acc < need) { acc += Math.hypot(r[j + 1][0] - r[j][0], r[j + 1][1] - r[j][1]); j++; }
        if (acc < need) break;
        const a = r[i], b = r[j], cl = Math.hypot(b[0] - a[0], b[1] - a[1]);
        let straight = cl > need * 0.94;
        for (let k = i + 1; k < j && straight; k++)
          straight = Math.abs((b[0] - a[0]) * (a[1] - r[k][1]) - (a[0] - r[k][0]) * (b[1] - a[1])) / cl < 1.1;
        acc -= Math.hypot(r[i + 1][0] - r[i][0], r[i + 1][1] - r[i][1]);
        if (!straight) continue;
        const x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2;
        if (x < 30 || y < 70 || x > W - 30 || y > H - 30) continue;
        if (out.some((o) => Math.hypot(o.x - x, o.y - y) < minDist)) continue;
        let ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
        if (ang > Math.PI / 2) ang -= Math.PI; else if (ang < -Math.PI / 2) ang += Math.PI;
        const c = Math.abs(Math.cos(ang)), sn = Math.abs(Math.sin(ang)), h = 11;
        out.push({ x, y, ang, t, w, box: [x - (w * c + h * sn) / 2, y - (w * sn + h * c) / 2, w * c + h * sn, w * sn + h * c] });
        break;                                                  // one label per line run
      }
      if (out.length >= max) return out;
    }
  }
  return out;
}
export function drawContourText(ctx, spots, color) {
  ctx.font = CONTOUR_FONT; ctx.letterSpacing = "0px"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillStyle = color;
  for (const s of spots) { ctx.save(); ctx.translate(s.x, s.y); ctx.rotate(s.ang); ctx.fillText(s.t, 0, 0.5); ctx.restore(); }
}

// ---- towns and villages (GeoNames, population ≥ 1000) — shown only when zoomed in, from a grid index ----
// zoom at which a town of this size may appear (smaller towns need a closer view)
export const townZoom = (pop) => (pop >= 50000 ? 6.8 : pop >= 15000 ? 7.8 : pop >= 5000 ? 8.8 : pop >= 2000 ? 9.8 : 10.8);
// Rivers by Natural Earth rank (0 = biggest … 12 = smallest): which ones show at a zoom
export const riverMax = (z) => (z < 3 ? 3 : z < 4.5 ? 5 : z < 5.5 ? 6 : z < 6.5 ? 7 : z < 7.5 ? 8 : z < 8.5 ? 9 : z < 9.5 ? 10 : z < 10.5 ? 11 : 12);
// minimum distance (px) from a city or town label's dot to any other city/town already placed:
// in crowded regions only the bigger places (placed first) show until you zoom in
export const SPREAD = { city: 46, town: 64 };
const fold = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
export class PointIndex {
  constructor(cell) { this.cell = cell; this.m = new Map(); }
  key(i, j) { return i * 65536 + j; }
  add(a, b, it) {
    const k = this.key(Math.floor(a / this.cell), Math.floor(b / this.cell));
    let l = this.m.get(k); if (!l) this.m.set(k, (l = [])); l.push(it);
  }
  // items in [a0,a1]×[b0,b1]; wrapA = width of a full turn in a (for longitudes), else 0
  query(a0, a1, b0, b1, wrapA = 0) {
    const out = [], c = this.cell;
    const n = wrapA ? Math.round(wrapA / c) : 0;
    const i0 = Math.floor(a0 / c), i1 = Math.floor(a1 / c), j0 = Math.floor(b0 / c), j1 = Math.floor(b1 / c);
    if ((i1 - i0) * (j1 - j0) > 40000) return out;                 // view too large: towns are not shown anyway
    for (let i = i0; i <= i1; i++) {
      const ii = n ? ((i + n / 2) % n + n) % n - n / 2 : i;
      for (let j = j0; j <= j1; j++) { const l = this.m.get(this.key(ii, j)); if (l) for (const it of l) out.push(it); }
    }
    return out;
  }
}
// rows: [name, iso, pop, lon, lat]; towns already among the Natural Earth cities are skipped
export function buildTowns(rows, cities, project) {
  const ne = new Map();
  for (const [n, , , lon, lat] of cities) { const k = fold(n); (ne.get(k) || ne.set(k, []).get(k)).push([lon, lat]); }
  const out = [];
  for (const [n, iso, pop, lon, lat] of rows) {
    if ((ne.get(fold(n)) || []).some(([x, y]) => Math.abs(x - lon) < 0.25 && Math.abs(y - lat) < 0.25)) continue;
    const p = project([lon, lat]); if (!p) continue;
    out.push({ t: n, st: "town", wx: p[0], wy: p[1], lon, lat, mz: townZoom(pop), xz: 99, kind: "town", iso, pop });
  }
  return out;
}

// Label hierarchy: what shows up at which zoom, and how big. Rough zoom guide (globe): the whole
// planet ≈ 2, a continent ≈ 3–3.5, a country ≈ 4.5–5, a region ≈ 6–7. Importance also sets the size.
const KM2 = 6371 * 6371;
// shorter country names for the map itself (search and stats keep the full ones)
const SHORT = {
  "People's Republic of China": "China", "United States of America": "United States", "Democratic Republic of the Congo": "DR Congo",
  "Republic of the Congo": "Congo", "Central African Republic": "Central African Rep.", "Bosnia and Herzegovina": "Bosnia and Herz.",
  "United Arab Emirates": "UAE", "Federated States of Micronesia": "Micronesia", "Turkish Republic of Northern Cyprus": "N. Cyprus",
  "French Southern and Antarctic Lands": "Fr. Southern Lands", "South Georgia and the South Sandwich Islands": "S. Georgia",
  "Heard Island and McDonald Islands": "Heard I.", "Saint Vincent and the Grenadines": "St. Vincent", "Dominican Republic": "Dominican Rep.",
  "Equatorial Guinea": "Eq. Guinea", "Saint Kitts and Nevis": "St. Kitts", "Saint Pierre and Miquelon": "St. Pierre",
  "Antigua and Barbuda": "Antigua", "São Tomé and Príncipe": "São Tomé", "Trinidad and Tobago": "Trinidad",
  "Turks and Caicos Islands": "Turks and Caicos", "United States Virgin Islands": "US Virgin Is.", "British Virgin Islands": "Br. Virgin Is.",
  "Northern Mariana Islands": "N. Mariana Is.", "British Indian Ocean Territory": "Br. Indian Ocean Terr.",
  "Australian Indian Ocean Territories": "Indian Ocean Terr.", "Ashmore and Cartier Islands": "Ashmore Is.",
};
const fontOf = (w, px, serif) => () => (serif ? `italic 400 ${px}px Spectral, Georgia, serif` : `${w} ${px}px 'Barlow Semi Condensed', sans-serif`);
const barlow = (w, px) => () => `${w} ${px}px Barlow, sans-serif`;
export function buildLabelItems(L, projection, areaByA3) {
  const out = [];
  const add = (t, st, lon, lat, mz, xz, extra) => {
    const p = projection([lon, lat]);
    if (!p) return;
    out.push({ t, st, wx: p[0], wy: p[1], mz, xz, lon, lat, ...extra });
  };
  for (const [n, kind, lon, lat, mz] of L.water) {
    if (kind === "ocean") add(n, "ocean", lon, lat, 0, 6, { kind });
  }
  // countries by area: the giants on the whole-planet view, the rest as you come closer
  for (const [n, a3, iso, lon, lat] of L.countries) {
    const km2 = (areaByA3.get(a3) || 0) * KM2;
    const [mz, px, ls] = km2 >= 1.5e6 ? [0, 13, 2] : km2 >= 4e5 ? [2.7, 12, 1.6] : km2 >= 1e5 ? [3.4, 11.5, 1.3]
      : km2 >= 2e4 ? [4.2, 11, 1.2] : km2 >= 2e3 ? [5, 11, 1] : [6.5, 10.5, 1];
    add(SHORT[n] || n, "country", lon, lat, mz, mz >= 6.5 ? 10 : 7.2,
      { kind: "country", iso, font: (z) => `600 ${px + (z > 4.5 ? 1 : 0)}px 'Barlow Semi Condensed', sans-serif`, ls, size: px + 1 });
  }
  for (const [n, iso, pop, lon, lat, mz, cap] of L.cities) {
    if (!cap) continue;
    const big = pop >= 5e6;
    add(n, "capital", lon, lat, Math.max(big ? 3 : pop >= 1e6 ? 3.6 : 4.3, mz - 1), 99,
      { kind: "capital", iso, pop, font: barlow(600, big ? 13 : 12), size: big ? 13 : 12 });
  }
  for (const [n, kind, lon, lat, mz] of L.water) {
    if (kind === "ocean" || kind === "lake") continue;
    const sea = kind === "sea";
    add(n, "sea", lon, lat, sea ? Math.max(3, mz + 0.8) : Math.max(4, mz + 1), 9,
      { kind, font: fontOf(0, sea && mz <= 2 ? 13 : sea ? 12 : 11, true), size: sea ? 12 : 11 });
  }
  const REGION = ["range", "desert", "plateau", "plain", "basin", "tundra", "delta", "peninsula", "valley", "wetland", "isthmus"];
  for (const [n, kind, lon, lat, mz] of L.physical) {
    if (!REGION.includes(kind)) continue;
    const major = mz <= 2;
    add(n, "region", lon, lat, Math.max(3, mz + 0.8), 8, { kind, font: fontOf(0, major ? 13 : 11.5, true), ls: major ? 2 : 1, size: major ? 13 : 11.5 });
  }
  for (const [n, iso, pop, lon, lat, mz, cap] of [...L.cities].sort((a, b) => b[2] - a[2])) {   // biggest first
    if (cap) continue;
    const px = pop >= 2e6 ? 12.5 : pop >= 3e5 ? 12 : 11;
    add(n, "city", lon, lat, Math.max(3.8, mz - 0.2), 99, { kind: "city", iso, pop, font: barlow(400, px), size: px });
  }
  for (const [n, kind, lon, lat] of L.landmarks) add(n, "landmark", lon, lat, 5, 99, { kind });
  for (const [n, kind, lon, lat, mz] of L.water) if (kind === "lake") add(n, "lake", lon, lat, Math.max(3.4, mz + 0.6), 99, { kind });
  for (const [n, kind, lon, lat, mz, elev] of L.physical) {
    if (kind === "peak") add(elev ? `${n} ${elev.toLocaleString("en-US")}` : n, "peak", lon, lat, mz + 0.5, 99, { kind, name: n });
  }
  for (const [n, kind, lon, lat, mz] of L.physical) {
    if (kind === "island" || kind === "islands") add(n, "isle", lon, lat, Math.max(3.6, mz + 0.8), 99, { kind });
    else if (["cape", "waterfall", "pole"].includes(kind)) add(n, "island", lon, lat, mz + 1, 99, { kind });
  }
  return out;
}

// grid-hashed collision boxes (64 px cells)
export class Grid {
  constructor() { this.c = new Map(); }
  *cells([x, y, w, h], pad) {
    for (let i = Math.floor((x - pad) / 64); i <= Math.floor((x + w + pad) / 64); i++)
      for (let j = Math.floor((y - pad) / 64); j <= Math.floor((y + h + pad) / 64); j++) yield i * 100003 + j;
  }
  free(b, pad) {
    const [x, y, w, h] = b;
    for (const k of this.cells(b, pad)) {
      const list = this.c.get(k);
      if (!list) continue;
      for (const [bx, by, bw, bh] of list)
        if (x < bx + bw + pad && x + w + pad > bx && y < by + bh + pad && y + h + pad > by) return false;
    }
    return true;
  }
  add(b) {
    for (const k of this.cells(b, 0)) { let l = this.c.get(k); if (!l) this.c.set(k, (l = [])); l.push(b); }
  }
}

export function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  let r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  const t = f < 0 ? 0 : 255, p = Math.abs(f);
  r = Math.round((t - r) * p + r); g = Math.round((t - g) * p + g); b = Math.round((t - b) * p + b);
  return `rgb(${r},${g},${b})`;
}
