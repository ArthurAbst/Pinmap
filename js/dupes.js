// Recognising a photo that is already on the map.
// A fingerprint is a 256-bit difference hash of the photo's thumbnail: the picture is shrunk to
// 17×16 grey cells and each bit says whether a cell is brighter than its right neighbour.
// It survives re-saving, re-compression and resizing (a photo sent through a messenger and
// saved back), but two different shots of the same view still differ in dozens of bits.

const W = 17, H = 16, S = 4;   // grey grid; each cell averages S×S pixels

export async function fingerprint(blob) {
  if (!blob) return null;
  let bmp;
  try { bmp = await createImageBitmap(blob); } catch { return null; }
  const c = document.createElement("canvas");
  c.width = W * S; c.height = H * S;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  const px = g.getImageData(0, 0, c.width, c.height).data;
  const grey = new Float32Array(W * H);
  for (let y = 0; y < c.height; y++)
    for (let x = 0; x < c.width; x++) {
      const i = (y * c.width + x) * 4;
      grey[((y / S) | 0) * W + ((x / S) | 0)] += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    }
  let hex = "";
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W - 1; x += 4) {
      let n = 0;
      for (let k = 0; k < 4; k++) n = (n << 1) | (grey[y * W + x + k] > grey[y * W + x + k + 1] ? 1 : 0);
      hex += n.toString(16);
    }
  return hex;   // 64 hex digits
}

const POP = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];
export function distance(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += POP[parseInt(a[i], 16) ^ parseInt(b[i], 16)];
  return d;
}

/**
 * Is the new photo n the same picture as the saved photo o?
 * n: { fp, date, ratio }, o: { fp, takenAt, ratio }.
 * When both have a capture time, a different second means a different shot; the same second
 * allows a looser match. Without a time, only a very close picture counts.
 */
export function sameShot(n, o) {
  if (n.takenAt != null && o.takenAt != null && Math.abs(n.takenAt - o.takenAt) > 2000) return false;
  if (n.ratio && o.ratio && Math.abs(Math.log(n.ratio / o.ratio)) > 0.04) return false;
  const d = distance(n.fp, o.fp);
  return n.takenAt != null && o.takenAt != null ? d <= 40 : d <= 18;
}
