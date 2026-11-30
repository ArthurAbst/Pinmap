// Sketched landmarks: small line drawings in the map's ink, shown once you zoom in to a country.
// Each drawing is an SVG path in a 32×32 box, ground line at y = 30. Tapping one starts a new pin
// with the landmark's name. A landmark you've already pinned (within ~3 km) isn't drawn.

export const SIGHT_Z = 5;   // about country scale

export const SIGHTS = [
  { name: "Eiffel Tower", country: "France", lon: 2.2945, lat: 48.8584,
    d: "M16 2v3M14 5h4M13.5 5 11 15M18.5 5 21 15M10 15h12M11 15 6 30M21 15 26 30M9 21h14M12.5 30Q16 22 19.5 30M4 30h24" },
  { name: "Colosseum", country: "Italy", lon: 12.4922, lat: 41.8902,
    d: "M4 12Q16 6 28 12V27Q16 31 4 27ZM4 17Q16 12.5 28 17M4 22Q16 17.5 28 22M8 13.5v3.5M12 12.5v3.5M16 12v3.5M20 12.5v3.5M24 13.5v3.5M8 18.5v3.5M12 17.5v4M16 17v4M20 17.5v4M24 18.5v3.5M8 23.5v4M12 22.5v5M16 22v5.5M20 22.5v5M24 23.5v4" },
  { name: "Big Ben", country: "United Kingdom", lon: -0.1246, lat: 51.5007,
    d: "M13 30V10h6v20M12 10h8M13 10l3-7 3 7M16 3V1M13.8 15.5a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0M16 15.5v-1.4M16 15.5h1.2M13 20h6M13 25h6M8 30h16" },
  { name: "Sagrada Família", country: "Spain", lon: 2.1744, lat: 41.4036,
    d: "M5 30V15l2-9 2 9v15M11 30V11l2-9 2 9v19M17 30V11l2-9 2 9v19M23 30V15l2-9 2 9v15M9 22h2M21 22h2M15 30v-5a1 1 0 0 1 2 0v5M3 30h26" },
  { name: "Acropolis", country: "Greece", lon: 23.7257, lat: 37.9715,
    d: "M3 30h26M5 27h22M6 14h20M5 14l11-6 11 6M7 14v13M10.5 14v13M14 14v13M18 14v13M21.5 14v13M25 14v13" },
  { name: "Brandenburg Gate", country: "Germany", lon: 13.3777, lat: 52.5163,
    d: "M3 30h26M4 12h24M5 12V9h22v3M13 9V6h6v3M6 12v18M10 12v18M14 12v18M18 12v18M22 12v18M26 12v18" },
  { name: "Saint Basil's Cathedral", country: "Russia", lon: 37.6231, lat: 55.7525,
    d: "M13.5 30V12h5v18M16 12c-3.5-2-3.5-6 0-8c3.5 2 3.5 6 0 8zM16 4V2M7 30v-8M11 30v-8M6 22h6M9 22c-3-2-3-5 0-7c3 2 3 5 0 7zM9 15v-2M21 30v-8M25 30v-8M20 22h6M23 22c-3-2-3-5 0-7c3 2 3 5 0 7zM23 15v-2M4 30h24" },
  { name: "Hagia Sophia", country: "Turkey", lon: 28.9801, lat: 41.0086,
    d: "M8 30V20h16v10M7 20h18M9 20a7 7 0 0 1 14 0M16 13v-2M4 30V12M3.3 12 4 7l.7 5M28 30V12M27.3 12 28 7l.7 5M2 30h28" },
  { name: "Gergeti Trinity Church", country: "Georgia", lon: 44.6216, lat: 42.6626,
    d: "M2 30Q10 20 16 21Q22 20 30 30M17 13 23 3l7 10M12 21v-5h8v5M12 16l4-3 4 3M15 13v-3h2v3M15 10l1-2 1 2" },
  { name: "Garni Temple", country: "Armenia", lon: 44.7302, lat: 40.1125,
    d: "M3 30h26M5 30v-2h22v2M7 28v-2h18v2M8 26V15M11.5 26V15M14.5 26V15M17.5 26V15M20.5 26V15M24 26V15M7 15h18M7 15l9-5 9 5" },
  { name: "Pyramids of Giza", country: "Egypt", lon: 31.1342, lat: 29.9792,
    d: "M2 30 11 14l9 16M11 14l3 16M15 30l7-12 7 12M22 18l2 12M1 30h30" },
  { name: "Petra", country: "Jordan", lon: 35.4444, lat: 30.3285,
    d: "M3 30V5Q16 1 29 5v25M8 30V18M12 30V18M20 30V18M24 30V18M7 18h18M8 18l8-4 8 4M12 12V7M20 12V7M14.5 12V8a1.5 1.5 0 0 1 3 0v4M11 12h10M15 30v-6h2v6" },
  { name: "Burj Khalifa", country: "United Arab Emirates", lon: 55.2744, lat: 25.1972,
    d: "M16 1v29M14 30V9l2-4 2 4v21M11 30V17l3-2M21 30V17l-3-2M8 30v-7l3-2M24 30v-7l-3-2M5 30h22" },
  { name: "Taj Mahal", country: "India", lon: 78.0421, lat: 27.1751,
    d: "M10 30V19h12v11M9 19h14M11 19c0-5 2.5-7 5-9c2.5 2 5 4 5 9M16 10V7M14 30v-5a2 2 0 0 1 4 0v5M4 30V13M3.5 13 4 11l.5 2M28 30V13M27.5 13l.5-2 .5 2M2 30h28" },
  { name: "Sigiriya", country: "Sri Lanka", lon: 80.7597, lat: 7.957,
    d: "M2 30h28M6 30Q7 14 12 11Q16 9 21 11Q26 14 26 30M12 11h9M9 24h4M14 30v-3h4v3" },
  { name: "Angkor Wat", country: "Cambodia", lon: 103.867, lat: 13.4125,
    d: "M2 30h28M4 30v-6h24v6M6 24v-4h20v4M14 20v-9M18 20v-9M14 11Q16 4 18 11M8 20v-4M11 20v-4M8 16Q9.5 11 11 16M21 20v-4M24 20v-4M21 16Q22.5 11 24 16" },
  { name: "Great Wall of China", country: "China", lon: 116.017, lat: 40.359,
    d: "M2 22l8-4 8 3 12-7M2 26l8-4 8 3 12-7M5 22v-2h2v2M22 18v-2h2v2M10 18v-7h4v8M10 11h4M11 11V9.5h2V11M2 30h28" },
  { name: "Mount Fuji", country: "Japan", lon: 138.7274, lat: 35.3606,
    d: "M1 30 12 9Q16 7 20 9l11 21M12 9l2 5 2-3 2 3 2-5" },
  { name: "Borobudur", country: "Indonesia", lon: 110.2038, lat: -7.6079,
    d: "M2 30h28M3 30v-3h26v3M5 27v-3h22v3M7 24v-3h18v3M9 21v-2h14v2M12 19a4 4 0 0 1 8 0M16 15v-4" },
  { name: "Statue of Liberty", country: "United States", lon: -74.0445, lat: 40.6892,
    d: "M11 30v-7h10v7M10 23h12M13 23l1-11Q16 10 18 12l1 11M14.6 10a1.4 1.4 0 1 0 2.8 0a1.4 1.4 0 1 0-2.8 0M14 8.4 13 7M16 8.2V6.6M18 8.4 19 7M17.6 12.5 21 5M20 5h2M20.3 5 21 2.5l.7 2.5M13.8 15 12 17l1 2M8 30h16" },
  { name: "Golden Gate Bridge", country: "United States", lon: -122.4783, lat: 37.8199,
    d: "M1 22h30M8 30V6M24 30V6M7 10h2M23 10h2M1 12Q6 6 8 6M8 6Q16 20 24 6M24 6Q26 6 31 12M12 22v-7M16 22v-9M20 22v-7" },
  { name: "Chichén Itzá", country: "Mexico", lon: -88.5686, lat: 20.6843,
    d: "M2 30h28M4 30l3-6h18l3 6M7 24l2-5h14l2 5M9 19l2-5h10l2 5M12 14V9h8v5M11 9h10M14.5 30V14M17.5 30V14" },
  { name: "Machu Picchu", country: "Peru", lon: -72.545, lat: -13.1631,
    d: "M14 30 22 6Q24 4 26 8l5 22M1 30h30M2 26h10M3 22h9M4 18h7M3 26v4M5 22v4M7 18v4" },
  { name: "Sugarloaf Mountain", country: "Brazil", lon: -43.1566, lat: -22.9486,
    d: "M1 30h30M3 30Q5 14 11 12Q16 12 17 30M17 30Q20 20 25 19Q29 20 30 30M11 12l14 7M17.5 14.5h2v2h-2z" },
  { name: "Moai", country: "Chile", lon: -109.3497, lat: -27.1258,
    d: "M11 30V20Q9 18 10 14Q10 6 15 5Q20 5 20 11l2 3-2 1v3l-2 2v10M13 11h4M2 30h28" },
  { name: "Mount Kilimanjaro", country: "Tanzania", lon: 37.3556, lat: -3.0674,
    d: "M1 30 10 16Q16 12 22 16l9 14M10 16l3 1 2-2 2 2 2-2 3 1" },
  { name: "Sydney Opera House", country: "Australia", lon: 151.2153, lat: -33.8568,
    d: "M2 26h28M4 26Q6 16 13 13Q11 20 12 26M11 26Q13 15 20 11Q18 19 19 26M18 26Q21 18 27 16Q25 21 26 26M1 30Q8 28 16 30Q24 28 31 30" },
];
for (const s of SIGHTS) s.path = new Path2D(s.d);

// size on screen grows a little as you come closer
export const sightSize = (z) => Math.round(Math.min(44, 30 + (z - SIGHT_Z) * 3.5));

/** Draw one sketch with its bottom-centre at (x, y), in CSS px of a context whose transform maps CSS px. */
export function drawSight(ctx, s, x, y, size, C) {
  const k = size / 32;
  ctx.save();
  ctx.translate(x - size / 2, y - size);
  ctx.scale(k, k);
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  ctx.strokeStyle = C["label-halo"]; ctx.lineWidth = 4.2 / k; ctx.stroke(s.path);
  ctx.strokeStyle = C.sight; ctx.lineWidth = 1.35 / k; ctx.stroke(s.path);
  ctx.restore();
}

/**
 * Place the sketches in view (before other labels, so they win): reserve their boxes in the label
 * grid, draw them with a small caption, and return hit boxes for taps.
 */
export function placeSights(list, z, toScreen, { ctx, grid, text, textW, C, W, H, fits = () => true }) {
  const hits = [];
  if (z < SIGHT_Z || !list?.length) return hits;
  const size = sightSize(z), font = "500 10.5px Barlow, sans-serif";
  for (const s of list) {
    const p = toScreen(s.lon, s.lat);
    if (!p) continue;
    const [x, y] = p;
    if (x < -size || y < 60 || x > W + size || y > H + size) continue;
    const tw = textW(font, 0, s.name);
    const icon = [x - size / 2, y - size, size, size], cap = [x - tw / 2, y + 2, tw, 12];
    if (!fits(icon) || !grid.free(icon, 2)) continue;
    const capOk = fits(cap) && grid.free(cap, 1);
    grid.add(icon);
    drawSight(ctx, s, x, y, size, C);
    if (capOk) { grid.add(cap); text(s.name, x, y + 8, font, C.sight, 0, "center"); }
    hits.push({ s, box: [icon[0] - 6, icon[1] - 6, size + 12, size + (capOk ? 26 : 12)] });
  }
  return hits;
}
