import { isLight } from "./theme";

const accent = () => (isLight() ? "#7d561c" : "#355691");

// A service report and a bill sit in the same frame as the promised credit.
function statement(ctx: CanvasRenderingContext2D, time: number, tilt: number) {
  ctx.save();
  ctx.translate(tilt * 12, 5 * Math.sin(time * 0.8));
  ctx.rotate(-0.048 + tilt * 0.035);
  ctx.fillStyle = accent();
  ctx.fillRect(-178, -228, 386, 482);
  ctx.fillStyle = "#f7f7ff";
  ctx.beginPath();
  ctx.moveTo(-196, -248);
  ctx.lineTo(196, -248);
  ctx.lineTo(196, 224);
  for (let x = 196; x > -196; x -= 14) {
    ctx.lineTo(x - 7, 232);
    ctx.lineTo(x - 14, 224);
  }
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#111";
  ctx.font = 'bold 44px "Times New Roman", "Liberation Serif", serif';
  ctx.fillText("Client bill", -160, -172);
  ctx.fillRect(-160, -144, 320, 2);
  ctx.font = '26px "Times New Roman", "Liberation Serif", serif';
  ctx.fillText("Service restored", -160, -94);
  ctx.fillText("Credit promised", -160, -38);
  ctx.strokeStyle = accent();
  ctx.lineWidth = 4;
  for (const y of [-102, -46]) {
    ctx.beginPath();
    ctx.moveTo(133, y);
    ctx.lineTo(142, y + 9);
    ctx.lineTo(159, y - 11);
    ctx.stroke();
  }
  ctx.setLineDash([7, 6]);
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(-160, 2);
  ctx.lineTo(160, 2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillText("Credit applied", -160, 55);
  ctx.fillText("—", 135, 55);
  ctx.save();
  ctx.translate(0, 131);
  ctx.rotate(-0.1);
  ctx.fillStyle = accent();
  ctx.lineWidth = 3;
  ctx.strokeRect(-138, -37, 276, 74);
  ctx.textAlign = "center";
  ctx.font = 'bold 34px "Times New Roman", "Liberation Serif", serif';
  ctx.fillText("NOT FOUND", 0, 12);
  ctx.restore();
  ctx.restore();
}

export function weave(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!;
  const { sin, cos, PI } = Math;
  let size = 0;
  return (
    pair: number,
    finish: number,
    time: number,
    tilt: number,
    pitch: number,
  ) => {
    const n = Math.min(
      1600,
      Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 2)),
    );
    if (n !== size) {
      canvas.width = canvas.height = size = n;
    }
    ctx.setTransform(n / 600, 0, 0, n / 600, n / 2, n / 2);
    ctx.clearRect(-300, -300, 600, 600);
    if (finish > 0.5) {
      ctx.globalCompositeOperation = "source-over";
      statement(ctx, time, tilt);
      return;
    }
    // Added light would vanish on the beige page.
    const bright = isLight() ? "#1d170c" : "#f7f7ff";
    ctx.globalCompositeOperation = isLight() ? "source-over" : "lighter";
    const mix = (a: number, b: number, t: number) => a + (b - a) * t;
    for (let i = 0; i < 120; i++) {
      const group = Math.floor(i / 40),
        f = (i % 40) / 39;
      const phase = (group * 2 * PI) / 3 + time * 0.49 + tilt * 0.8;
      const lift = (group - 1) * 105 + sin(phase) * 12;
      const edge = i % 40 === 0 || i % 40 === 39;
      ctx.strokeStyle = group === 1 ? bright : accent();
      ctx.lineWidth = edge ? 1.8 : 1.15;
      ctx.globalAlpha = edge ? 0.92 : 0.3 + 0.22 * f;
      ctx.beginPath();
      const pulse = (time * 0.19 + group / 3) % 1;
      let px = 0,
        py = 0;

      for (let j = 0; j <= 100; j++) {
        const u = j / 100,
          a = u - 0.5,
          b = f - 0.5;
        const wave = sin(u * PI * 1.55 + time * 0.7 + f * 2);
        const pageX = a * 490;
        const envelope = Math.exp(-22 * (a - 0.09 * wave) ** 2);
        const pageY =
          lift * 0.34 +
          b * 62 +
          envelope * (92 + 56 * f) * sin(21 * u + phase + f);
        const angle = phase + u * PI * 2.2 + f * 1.5;
        const braidX = a * 486 + cos(angle) * 24,
          braidY = sin(angle) * (105 + 45 * f) - a * 140;
        const x = mix(pageX, braidX, pair) + tilt * 32 * (group - 1);
        const y = mix(pageY, braidY, pair) + pitch * 35 * a;
        ctx.lineTo(x, y);
        if (j === Math.round(pulse * 100)) {
          px = x;
          py = y;
        }
      }
      ctx.stroke();
      if (i % 8 === 0) {
        ctx.globalAlpha = 0.9 * sin(pulse * PI);
        ctx.fillStyle = bright;
        ctx.beginPath();
        ctx.arc(px, py, 2.5, 0, PI * 2);
        ctx.fill();
      }
    }
  };
}
