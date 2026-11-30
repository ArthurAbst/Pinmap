// Landmarks drawn as small colour illustrations (OpenMoji, CC BY-SA 4.0, https://openmoji.org),
// shown when zoomed in to a region. The icon sits centred on the exact spot (not above it), so it
// stays in the right country. Tapping one starts a new pin with the landmark's name. A landmark you've
// already pinned (within ~3 km) isn't drawn. Icons: data/sights/<code>.svg.

export const SIGHT_Z = 6.3;

export const SIGHTS = [
  ["Eiffel Tower", "France", 2.2945, 48.8584, "E205"],
  ["Colosseum", "Italy", 12.4922, 41.8902, "1F3DF"],
  ["Big Ben", "United Kingdom", -0.1246, 51.5007, "1F3F0"],
  ["Sagrada Família", "Spain", 2.1744, 41.4036, "26EA"],
  ["Acropolis", "Greece", 23.7257, 37.9715, "1F3DB"],
  ["Brandenburg Gate", "Germany", 13.3777, 52.5163, "1F3DB"],
  ["Saint Basil's Cathedral", "Russia", 37.6231, 55.7525, "26EA"],
  ["Hagia Sophia", "Turkey", 28.9801, 41.0086, "1F54C"],
  ["Gergeti Trinity Church", "Georgia", 44.6216, 42.6626, "26EA"],
  ["Garni Temple", "Armenia", 44.7302, 40.1125, "1F3DB"],
  ["Pyramids of Giza", "Egypt", 31.1342, 29.9792, "E20F"],
  ["Petra", "Jordan", 35.4444, 30.3285, "1F3DB"],
  ["Burj Khalifa", "United Arab Emirates", 55.2744, 25.1972, "1F3D9"],
  ["Taj Mahal", "India", 78.0421, 27.1751, "1F54C"],
  ["Sigiriya", "Sri Lanka", 80.7597, 7.957, "26F0"],
  ["Angkor Wat", "Cambodia", 103.867, 13.4125, "1F6D5"],
  ["Great Wall of China", "China", 116.017, 40.359, "1F9F1"],
  ["Mount Fuji", "Japan", 138.7274, 35.3606, "1F5FB"],
  ["Borobudur", "Indonesia", 110.2038, -7.6079, "1F6D5"],
  ["Statue of Liberty", "United States", -74.0445, 40.6892, "1F5FD"],
  ["Golden Gate Bridge", "United States", -122.4783, 37.8199, "1F309"],
  ["Chichén Itzá", "Mexico", -88.5686, 20.6843, "E20F"],
  ["Machu Picchu", "Peru", -72.545, -13.1631, "1F3DE"],
  ["Sugarloaf Mountain", "Brazil", -43.1566, -22.9486, "1F6A1"],
  ["Moai", "Chile", -109.3497, -27.1258, "1F5FF"],
  ["Mount Kilimanjaro", "Tanzania", 37.3556, -3.0674, "1F3D4"],
  ["Sydney Opera House", "Australia", 151.2153, -33.8568, "1F3AD"],
  ["Tokyo Tower", "Japan", 139.7454, 35.6586, "1F5FC"],
].map(([name, country, lon, lat, icon]) => ({ name, country, lon, lat, icon }));

// icons load on first use; listeners get a call when one arrives (to redraw)
const imgs = new Map(), listeners = new Set();
let poke = 0;
const loaded = () => { if (!poke) poke = setTimeout(() => { poke = 0; listeners.forEach((f) => f()); }, 60); };
export const onSightIcons = (f) => listeners.add(f);
function img(code) {
  let im = imgs.get(code);
  if (!im) {
    im = new Image();
    im.onload = loaded;
    im.src = `data/sights/${code}.svg`;
    imgs.set(code, im);
  }
  return im.complete && im.naturalWidth ? im : null;
}

export const sightSize = (z) => Math.round(Math.min(46, 32 + (z - SIGHT_Z) * 4));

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
    const im = img(s.icon);
    if (!im) continue;
    const tw = textW(font, 0, s.name);
    const icon = [x - r, y - r, size, size], cap = [x - tw / 2, y + r + 1, tw, 12];
    if (!fits(icon) || !grid.free(icon, 2)) continue;
    const capOk = fits(cap) && grid.free(cap, 1);
    grid.add(icon);
    ctx.save();
    ctx.globalAlpha = 0.8; ctx.fillStyle = C["label-halo"];
    ctx.beginPath(); ctx.arc(x, y, r * 0.86, 0, 7); ctx.fill();
    ctx.globalAlpha = 1; ctx.drawImage(im, x - r, y - r, size, size);
    ctx.restore();
    if (capOk) { grid.add(cap); text(s.name, x, y + r + 7, font, C.sight, 0, "center"); }
    hits.push({ s, box: [x - r - 4, y - r - 4, size + 8, size + (capOk ? 22 : 8)] });
  }
  return hits;
}
