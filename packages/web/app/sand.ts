// A fixed screen print. Sample the slopes once per viewport, never on scroll.
export function drawSand(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
) {
  const density = Math.min(
    devicePixelRatio,
    1.5,
    Math.sqrt(4200000 / (width * height)),
  );
  const w = Math.round(width * density),
    h = Math.round(height * density);
  if (canvas.width === w && canvas.height === h) return;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const image = ctx.createImageData(w, h);
  const pixels = image.data;
  let seed = 7419;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }

  // The crests divide a lit windward slope from a steeper slip face.
  const back = new Float32Array(w),
    front = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const u = x / w;
    back[x] =
      0.24 +
      0.42 * u +
      0.055 * Math.sin(7 * u + 0.4) -
      0.012 * Math.sin(13 * u);
    front[x] =
      0.87 -
      0.28 * u +
      0.068 * Math.sin(5 * u - 0.5) +
      0.012 * Math.cos(12 * u);
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = y / h;
      const jitter = (random() - 0.5) * 0.004;
      const a = v - back[x] + jitter,
        b = v - front[x] + jitter;
      const distance = b > 0 ? b : a;
      const fade = Math.max(
        0,
        1 - Math.abs(distance) / (distance < 0 ? 0.18 : 0.14),
      );
      const slope = fade * fade;
      const grain = random() + random() - 1;
      const shade = grain * 0.38 + (distance < 0 ? 0.065 : -0.26) * slope;
      const fleck = random() < 0.055 + 0.27 * slope;
      const value =
        shade + (fleck ? (random() - 0.47) * (0.46 + 0.65 * slope) : 0);
      const i = (y * w + x) * 4;
      pixels[i] = pixels[i + 1] = value > 0 ? 247 : 0;
      pixels[i + 2] = value > 0 ? 255 : 0;
      pixels[i + 3] = Math.abs(value) * 255;
    }
  }
  ctx.putImageData(image, 0, 0);
}
