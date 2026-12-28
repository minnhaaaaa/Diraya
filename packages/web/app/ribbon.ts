// Project a bundle of fine filaments along a twisting loop. Front-facing
// strands catch more light, then flatten into waves as the gallery comes in.
export function makeRibbon(canvas: HTMLCanvasElement, companion = false) {
  const ctx = canvas.getContext("2d")!;
  const tau = 2 * Math.PI;
  let w = 0,
    h = 0;
  function resize(width: number, height: number) {
    w = width;
    h = height;
    const ratio = Math.min(devicePixelRatio, 2, 2200 / w);
    canvas.width = w * ratio;
    canvas.height = h * ratio;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }
  function draw(time: number, tilt: number, pitch: number, travel: number) {
    const { sin, cos } = Math;
    const phase = time * 0.57 + travel * 3;
    const roll = 0.24 * sin(phase) + tilt * 0.72 + travel * 1.6;
    const turn = 0.52 * sin(phase * 0.65) + pitch * 0.65;
    const radius = Math.min(w * 0.1, h * 0.094);
    const cy = h * (companion ? 0.5 : 0.35 - 0.12 * travel);
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = "lighter";
    ctx.lineWidth = 0.78;
    const count = companion ? 52 : w < 700 ? 78 : 106;
    for (let k = 0; k < count; k++) {
      const v = k / (count - 1) - 0.5;
      const hair = k % 11 === 0;
      const off = v * (hair ? 1.49 : 1);
      ctx.beginPath();
      for (let j = 0; j <= 196; j++) {
        const u = j / 196;
        const a = u * tau;
        const twist = 3 * a + phase + off * 1.3;
        const width = off * (1.35 + 0.4 * cos(phase + 2 * a));
        const x = sin(a) + 1.98 * sin(2 * a) + width * cos(twist);
        const y = cos(a) - 1.82 * cos(2 * a) + width * sin(twist);
        const z = -sin(3 * a) + off * cos(phase + a);
        const depth = z * cos(turn) + y * sin(turn);
        const ry = y * cos(turn) - z * sin(turn);
        const scale = radius * (1 + 0.07 * depth);
        const px = (x * cos(roll) - ry * sin(roll)) * scale * 1.23;
        const py = (x * sin(roll) + ry * cos(roll)) * scale * 0.69;
        const wave = sin(u * tau * 1.6 + phase + v) * h * 0.08 + v * h * 0.17;
        ctx.lineTo(
          w / 2 +
            tilt * w * 0.065 +
            px * (1 - travel) +
            (u - 0.5) * w * 1.3 * travel,
          cy + pitch * 24 + py * (1 - travel) + wave * travel,
        );
      }
      const light = 0.5 + 0.5 * cos(v * 13 - phase * 1.6);
      ctx.strokeStyle = hair
        ? "rgba(130,218,255,.32)"
        : `rgba(40,${148 + light * 78},255,${0.12 + light * 0.32})`;
      ctx.stroke();
    }
    // Faint points of light around the loop.
    for (let i = 0; i < 175; i++) {
      const a = i * 2.4 + phase * 0.17;
      const r = radius * (1 + (2.8 * ((i * 37) % 173)) / 173);
      ctx.fillStyle = `rgba(151,219,255,${0.28 + 0.25 * sin(i + phase * 3)})`;
      ctx.fillRect(
        w * 0.5 + cos(a) * r * 1.65,
        cy + sin(a) * r * 0.68,
        1.25,
        1.25,
      );
    }
  }
  return { draw, resize };
}
