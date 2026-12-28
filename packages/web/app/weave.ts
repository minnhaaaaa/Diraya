// Keep the same filaments throughout the scroll. Each point has a position
// on a page, in a braid and on a pair of bid timelines.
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
    ctx.globalCompositeOperation = "lighter";
    const mix = (a: number, b: number, t: number) => a + (b - a) * t;
    for (let i = 0; i < 120; i++) {
      const group = Math.floor(i / 40),
        f = (i % 40) / 39;
      const phase = (group * 2 * PI) / 3 + time * 0.49 + tilt * 0.8;
      const lift = (group - 1) * 105 + sin(phase) * 12;
      const edge = i % 40 === 0 || i % 40 === 39;
      ctx.strokeStyle = group === 1 ? "#f7f7ff" : "#355691";
      ctx.lineWidth = edge ? 1.8 : 1.15;
      ctx.globalAlpha = edge ? 0.92 : 0.3 + 0.22 * f;
      ctx.beginPath();
      const pulse = (time * 0.19 + group / 3) % 1;
      let px = 0,
        py = 0;
      // The two timelines share a start date and the same distance per day.
      const previous = i < 60;
      const timelineLength = previous ? 480 : 336;
      const strand = i % 60;
      if (finish > 0.5) {
        ctx.strokeStyle = previous ? "#355691" : "#f7f7ff";
        ctx.globalAlpha = 0.4 + 0.2 * cos(strand * 0.4 + time);
        ctx.lineWidth = 0.85;
      }
      for (let j = 0; j <= 100; j++) {
        const u = j / 100,
          a = u - 0.5,
          b = f - 0.5;
        const wave = sin(u * PI * 1.55 + time * 0.7 + f * 2);
        const pageX = a * 344 + b * 160,
          pageY = b * 138 - a * 88 + lift + wave * 24;
        const angle = phase + u * PI * 2.2 + f * 1.5;
        const braidX = a * 486 + cos(angle) * 24,
          braidY = sin(angle) * (105 + 45 * f) - a * 140;
        const timelineX = -240 + timelineLength * u;
        const timelineY =
          (previous ? -92 : 120) +
          strand * 1.28 +
          sin(u * PI) * sin(6 * u + strand * 0.09 + time) * 15;
        const x =
          mix(mix(pageX, braidX, pair), timelineX, finish) +
          tilt * 32 * (group - 1) * (1 - finish);
        const y =
          mix(mix(pageY, braidY, pair), timelineY, finish) + pitch * 35 * a;
        ctx.lineTo(x, y);
        if (j === Math.round(pulse * 100)) {
          px = x;
          py = y;
        }
      }
      ctx.stroke();
      if (i % 8 === 0) {
        ctx.globalAlpha = 0.9 * sin(pulse * PI);
        ctx.fillStyle = "#f7f7ff";
        ctx.beginPath();
        ctx.arc(px, py, 2.5, 0, PI * 2);
        ctx.fill();
      }
    }
    if (finish > 0.5) {
      ctx.globalAlpha = (finish - 0.5) * 2;
      ctx.fillStyle = "#f7f7ff";
      ctx.font = '600 34px "Manrope Variable", sans-serif';
      ctx.fillText("Last bid", -240, -122);
      ctx.fillText("New tender", -240, 90);
      ctx.textAlign = "right";
      ctx.fillText("30 days", 240, -122);
      ctx.fillText("21 days", 240, 90);
      ctx.textAlign = "left";
    }
  };
}
