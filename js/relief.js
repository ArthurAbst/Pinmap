// Shaded relief, computed in the browser from open elevation tiles (Terrarium PNGs from the
// Terrain Tiles dataset on AWS Open Data: SRTM, GMTED, ETOPO1 and others, via Mapzen).
// Each tile becomes a grey hillshade (white = flat or sea) that is drawn — reprojected in small
// pieces onto our own map — into a layer, and the layer is multiplied over the land.

const TILE = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const MAX_Z = 12, MAX_TILES = 110, CONCURRENT = 6;
const RAD = Math.PI / 180;

const lonOf = (x, z) => (x / 2 ** z) * 360 - 180;
const latOf = (y, z) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) / RAD;
const tx = (lon, z) => ((lon + 180) / 360) * 2 ** z;
const ty = (lat, z) => {
  const s = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * RAD);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 2 ** z;
};

export function createRelief(onUpdate) {
  const cache = new Map();          // "z/x/y" -> { img, state: "loading" | "ok" | "none", used }
  let queue = [], active = 0, tick = 0, notify = 0;
  const layer = document.createElement("canvas"), lg = layer.getContext("2d");

  // ---------- loading + shading ----------
  function want(z, x, y) {
    const k = `${z}/${x}/${y}`;
    let t = cache.get(k);
    if (t) { t.used = tick; return t; }
    t = { state: "queued", used: tick, z, x, y, k };
    cache.set(k, t); queue.push(t);
    return t;
  }
  function pump() {
    queue = queue.filter((t) => t.state === "queued" && t.used >= tick - 1);   // forget tiles scrolled away
    while (active < CONCURRENT && queue.length) {
      const t = queue.shift(); t.state = "loading"; active++;
      load(t).catch(() => { t.state = "none"; }).finally(() => { active--; pump(); poke(); });
    }
  }
  function poke() {             // new tiles in: redraw, but at most a few times a second
    if (notify) return;
    notify = setTimeout(() => { notify = 0; onUpdate(); }, 120);
  }
  async function load(t) {
    const r = await fetch(TILE(t.z, t.x, t.y), { mode: "cors" });
    if (!r.ok) throw new Error(r.status);
    const bmp = await createImageBitmap(await r.blob());
    const c = document.createElement("canvas"); c.width = c.height = 256;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(bmp, 0, 0, 256, 256); bmp.close?.();
    const im = g.getImageData(0, 0, 256, 256);
    shade(im.data, t.z, latOf(t.y + 0.5, t.z));
    g.putImageData(im, 0, 0);
    t.img = c; t.state = "ok";
    trim();
  }
  function trim() {
    const ok = [...cache.values()].filter((t) => t.state === "ok" || t.state === "none");
    if (ok.length <= MAX_TILES) return;
    ok.sort((a, b) => a.used - b.used);
    for (const t of ok.slice(0, ok.length - MAX_TILES)) cache.delete(t.k);
  }
  // Hillshade (light from the north-west, 45° high). Coarse tiles flatten mountains, so they get
  // more exaggeration. Output: grey, white where flat or below sea level.
  function shade(px, z, lat) {
    const N = 256, e = new Float32Array(N * N);
    for (let i = 0, j = 0; i < e.length; i++, j += 4) e[i] = px[j] * 256 + px[j + 1] + px[j + 2] / 256 - 32768;
    const res = (40075016.7 * Math.cos(lat * RAD)) / (N * 2 ** z);        // metres per pixel
    const exag = z <= 3 ? 14 : z <= 5 ? 8 : z <= 7 ? 4 : z <= 9 ? 2.5 : 1.6;
    const k = exag / (8 * res);
    const alt = 45 * RAD, lx = -Math.cos(alt) / Math.SQRT2, ly = -Math.cos(alt) / Math.SQRT2, lz = Math.sin(alt);
    const at = (x, y) => e[Math.min(N - 1, Math.max(0, y)) * N + Math.min(N - 1, Math.max(0, x))];
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = y * N + x, o = i * 4;
      let v = 255;
      if (e[i] > 0) {
        // Horn's method
        const a = at(x - 1, y - 1), b = at(x, y - 1), c = at(x + 1, y - 1);
        const d = at(x - 1, y), f = at(x + 1, y);
        const g = at(x - 1, y + 1), h = at(x, y + 1), ii = at(x + 1, y + 1);
        const dzdx = ((c + 2 * f + ii) - (a + 2 * d + g)) * k;             // east
        const dzdy = ((g + 2 * h + ii) - (a + 2 * b + c)) * k;             // south (image y)
        const il = (-dzdx * lx - dzdy * ly + lz) / Math.sqrt(dzdx * dzdx + dzdy * dzdy + 1);
        const s = Math.min(1, Math.max(0, il) / lz);                        // 1 = as bright as flat ground
        v = 255 * (1 - 0.62 * (1 - s));
      }
      px[o] = px[o + 1] = v; px[o + 2] = Math.min(255, v + 6); px[o + 3] = 255;
    }
  }

  // ---------- drawing ----------
  // Which tile zoom to use.
  function tileZoom(kmPerPx, lat) {
    const z = Math.log2((40075 * Math.cos(lat * RAD)) / (256 * kmPerPx));
    return Math.max(1, Math.min(MAX_Z, Math.floor(z - 0.3)));   // ~1.5–3 screen px per tile pixel: light on mobile data
  }
  // The best loaded image for a tile: itself, or a piece of a loaded ancestor.
  function source(z, x, y) {
    for (let up = 0; up <= Math.min(z, 5); up++) {
      const s = 2 ** up, t = cache.get(`${z - up}/${Math.floor(x / s)}/${Math.floor(y / s)}`);
      if (t?.state === "ok") {
        t.used = tick;
        const sub = 256 / s;
        return { img: t.img, sx: (x - Math.floor(x / s) * s) * sub, sy: (y - Math.floor(y / s) * s) * sub, size: sub };
      }
    }
    return null;
  }

  /**
   * ctx       target context (any transform; restored afterwards)
   * w, h      target size in device pixels
   * project   (lon, lat) => [x, y] in target device pixels, or null when not visible
   * bbox      [lon0, lat0, lon1, lat1] of the view (lon may run past ±180 on the globe)
   * kmPerPx   ground size of one CSS pixel at the view centre, lat = its latitude
   * fast      fewer pieces (while the globe is spinning)
   */
  function draw(ctx, { w, h, project, bbox, kmPerPx, lat, fast = false }) {
    tick++;
    const z = tileZoom(kmPerPx, lat), n = 2 ** z;
    const x0 = Math.floor(tx(bbox[0], z)), x1 = Math.floor(tx(bbox[2], z) - 1e-9);
    const y0 = Math.max(0, Math.floor(ty(bbox[3], z))), y1 = Math.min(n - 1, Math.floor(ty(bbox[1], z)));
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 90) return;                      // safety: never a flood of tiles
    if (layer.width !== w || layer.height !== h) { layer.width = w; layer.height = h; }
    lg.setTransform(1, 0, 0, 1, 0, 0);
    lg.fillStyle = "#fff"; lg.fillRect(0, 0, w, h);
    lg.imageSmoothingEnabled = true;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, order = [];
    for (let X = x0; X <= x1; X++) for (let Y = y0; Y <= y1; Y++) order.push([X, Y]);
    order.sort((a, b) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(b[0] - cx, b[1] - cy));
    let drew = false;
    for (const [X, Y] of order) {
      const xw = ((X % n) + n) % n;
      want(z, xw, Y);
      const src = source(z, xw, Y);
      if (!src) continue;
      drew = drawTile(src, z, X, Y, project, fast) || drew;
    }
    pump();
    if (!drew) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "multiply";
    ctx.drawImage(layer, 0, 0);
    ctx.restore();
  }
  // a tile reprojected as a grid of small affine pieces
  function drawTile(src, z, X, Y, project, fast) {
    const corner = (u, v) => project(lonOf(X + u, z), latOf(Y + v, z));
    const p = [corner(0, 0), corner(1, 0), corner(0, 1), corner(1, 1), corner(0.5, 0.5)];
    const ok = p.filter(Boolean);
    if (!ok.length) return false;
    let size = 0;
    for (const a of ok) for (const b of ok) size = Math.max(size, Math.hypot(a[0] - b[0], a[1] - b[1]));
    const n = Math.max(1, Math.min(fast ? 6 : 16, Math.ceil(size / (fast ? 120 : 56)), z <= 3 ? 16 : 99));
    const cell = src.size / n;
    const P = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) P.push(corner(i / n, j / n));
    let any = false;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = P[j * (n + 1) + i], b = P[j * (n + 1) + i + 1], c = P[(j + 1) * (n + 1) + i], d = P[(j + 1) * (n + 1) + i + 1];
      if (!a || !b || !c || !d) continue;
      const u0 = src.sx + i * cell, v0 = src.sy + j * cell;
      // affine map source (u,v) -> target, fitted to three corners
      const A = (b[0] - a[0]) / cell, B = (b[1] - a[1]) / cell, Cc = (c[0] - a[0]) / cell, D = (c[1] - a[1]) / cell;
      lg.setTransform(A, B, Cc, D, a[0] - A * u0 - Cc * v0, a[1] - B * u0 - D * v0);
      // half a pixel of overlap hides the seams between pieces
      const ex = 0.6;
      lg.drawImage(src.img, u0 - ex, v0 - ex, cell + 2 * ex, cell + 2 * ex, u0 - ex, v0 - ex, cell + 2 * ex, cell + 2 * ex);
      any = true;
    }
    return any;
  }

  return { draw };
}
