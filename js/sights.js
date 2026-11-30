// Landmarks drawn as small silhouettes of the actual building or monument, in the map's ink, shown
// when zoomed in to a region. The icon sits centred on the exact spot, so it stays in the right
// country. Tapping one starts a new pin with the landmark's name; a landmark you've already pinned
// (within ~3 km) isn't drawn.
// Icons (data/sights.json): MingCute (Apache 2.0, github.com/Richard9394/MingCute) and
// game-icons.net (CC BY 3.0, by Lorc, Delapouite & contributors), via Iconify.

export const SIGHT_Z = 6.3;
export const SIGHTS = [];

const listeners = new Set();
let poke = 0;
const changed = () => { if (!poke) poke = setTimeout(() => { poke = 0; listeners.forEach((f) => f()); }, 60); };
export const onSightIcons = (f) => listeners.add(f);

fetch("data/sights.json").then((r) => r.json()).then((list) => { SIGHTS.push(...list); changed(); }).catch(() => {});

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
 * draw them with a small caption below, and return hit boxes for taps.
 */
export function placeSights(list, z, toScreen, { ctx, grid, text, textW, C, W, H, fits = () => true }) {
  const hits = [];
  if (z < SIGHT_Z || !list?.length) return hits;
  const size = sightSize(z), r = size / 2, font = "500 10.5px Barlow, sans-serif";
  for (const s of list) {
    const p = toScreen(s.lon, s.lat);
    if (!p) continue;
    const [x, y] = p;
    if (x < -size || y < 60 || x > W + size || y > H + size) continue;
    const ink = img(s, C.sight), halo = img(s, C["label-halo"]);
    if (!ink || !halo) continue;
    const tw = textW(font, 0, s.name);
    const icon = [x - r, y - r, size, size], cap = [x - tw / 2, y + r + 1, tw, 12];
    if (!fits(icon) || !grid.free(icon, 2)) continue;
    const capOk = fits(cap) && grid.free(cap, 1);
    grid.add(icon);
    for (const [dx, dy] of RING) ctx.drawImage(halo, x - r + dx * 1.8, y - r + dy * 1.8, size, size);   // light outline
    ctx.drawImage(ink, x - r, y - r, size, size);
    if (capOk) { grid.add(cap); text(s.name, x, y + r + 7, font, C.sight, 0, "center"); }
    hits.push({ s, box: [x - r - 4, y - r - 4, size + 8, size + (capOk ? 22 : 8)] });
  }
  return hits;
}
