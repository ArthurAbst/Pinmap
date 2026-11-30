// Landmarks drawn as small silhouettes of the actual building or monument, in the map's ink, shown
// when zoomed in to a region. The icon sits centred on the exact spot, so it stays in the right
// country. Tapping one starts a new pin with the landmark's name; a landmark you've already pinned
// (within ~3 km) isn't drawn.
// Icons (data/sights.json), via Iconify: MingCute (Apache 2.0), Hugeicons and IconOven (MIT),
// game-icons.net (CC BY 3.0, by Lorc, Delapouite & contributors), Font Awesome (CC BY 4.0).

export const SIGHT_Z = 6.3;
export const SIGHTS = [];

const listeners = new Set();
let poke = 0;
const changed = () => { if (!poke) poke = setTimeout(() => { poke = 0; listeners.forEach((f) => f()); }, 60); };
export const onSightIcons = (f) => listeners.add(f);

// one landmark per city: of two closer than 25 km, the one listed first stays
const near = (a, b) => Math.hypot((a.lon - b.lon) * 111.32 * Math.cos((a.lat * Math.PI) / 180), (a.lat - b.lat) * 110.57) < 25;
fetch("data/sights.json").then((r) => r.json()).then((list) => {
  for (const s of list) if (!SIGHTS.some((o) => near(o, s))) SIGHTS.push(s);
  changed();
}).catch(() => {});

// one image per icon and colour, built from the icon's SVG with currentColor set
const imgs = new Map();
function img(s, color) {
  const k = s.src + "|" + color;
  let im = imgs.get(k);
  if (!im) {
    im = new Image();
    im.onload = changed;
    im.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${s.w} ${s.h}" width="96" height="96" style="color:${color}">${s.body}</svg>`);
    imgs.set(k, im);
  }
  return im.complete && im.naturalWidth ? im : null;
}

export const sightSize = (z) => Math.round(Math.min(44, 30 + (z - SIGHT_Z) * 4));
const RING = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]];

/**
 * Place the icons in view (before other labels, so they win): reserve their boxes in the label grid,
 * draw them (no caption — the name shows when tapped), and return hit boxes for taps.
 */
export function placeSights(list, z, toScreen, { ctx, grid, text, textW, C, W, H, fits = () => true }) {
  const hits = [];
  if (z < SIGHT_Z || !list?.length) return hits;
  const size = sightSize(z), r = size / 2;
  for (const s of list) {
    const p = toScreen(s.lon, s.lat);
    if (!p) continue;
    const [x, y] = p;
    if (x < -size || y < 60 || x > W + size || y > H + size) continue;
    const ink = img(s, C.sight), halo = img(s, C["label-halo"]);
    if (!ink || !halo) continue;
    // on the spot if free; otherwise just left of it or just below (a city label is usually to the right)
    let icon = null;
    for (const [ox, oy] of [[0, 0], [-r - 10, 0], [0, r + 10], [0, -r - 10], [-r - 8, r + 8]]) {
      const b = [x + ox - r, y + oy - r, size, size];
      if (fits(b) && grid.free(b, 2)) { icon = b; break; }
    }
    if (!icon) continue;
    grid.add(icon);
    const [ix, iy] = icon;
    for (const [dx, dy] of RING) ctx.drawImage(halo, ix + dx * 1.8, iy + dy * 1.8, size, size);   // light outline
    ctx.drawImage(ink, ix, iy, size, size);
    hits.push({ s, box: [ix - 4, iy - 4, size + 8, size + 8] });   // no caption: the name shows on tap
  }
  return hits;
}
