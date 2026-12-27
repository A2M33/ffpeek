/** Decodes the 8-bit RGBA PNGs that ffmpeg writes for ffpeek. */
import { inflateSync } from "node:zlib";

export function decodePng(file) {
  const width = file.readUInt32BE(16);
  const height = file.readUInt32BE(20);
  if (file[24] !== 8 || file[25] !== 6 || file[28] !== 0) throw new Error("expected an 8-bit RGBA PNG");
  const data = [];
  for (let at = 8; at < file.length; ) {
    const length = file.readUInt32BE(at);
    if (file.toString("latin1", at + 4, at + 8) === "IDAT") data.push(file.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * 4;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x;
      const a = x >= 4 ? pixels[at - 4] : 0;
      const b = y > 0 ? pixels[at - stride] : 0;
      const c = x >= 4 && y > 0 ? pixels[at - stride - 4] : 0;
      let guess = 0;
      if (filter === 1) guess = a;
      else if (filter === 2) guess = b;
      else if (filter === 3) guess = (a + b) >> 1;
      else if (filter === 4) {
        const pa = Math.abs(b - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + b - 2 * c);
        guess = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[at] = raw[y * (stride + 1) + 1 + x] + guess;
    }
  }
  return { width, height, pixels };
}

/** "transparent" or "black" when the whole picture is, otherwise undefined. */
export function emptyKind({ pixels }) {
  let brightest = 0;
  let alpha = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    alpha = Math.max(alpha, pixels[i + 3]);
    if (pixels[i + 3] > 0) brightest = Math.max(brightest, pixels[i], pixels[i + 1], pixels[i + 2]);
  }
  if (alpha === 0) return "transparent";
  return brightest <= 6 ? "black" : undefined;
}

/** Whether two pictures look the same, give or take rounding in colour conversion. */
export function looksSame(a, b) {
  if (a.width !== b.width || a.height !== b.height) return false;
  for (let i = 0; i < a.pixels.length; i++) if (Math.abs(a.pixels[i] - b.pixels[i]) > 3) return false;
  return true;
}
