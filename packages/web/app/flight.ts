type Point = [number, number];
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const ease = (t: number) => t * t * (3 - 2 * t);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function cubic(a: number, b: number, c: number, d: number, t: number) {
  const s = 1 - t;
  return s * s * s * a + 3 * s * s * t * b + 3 * s * t * t * c + t * t * t * d;
}

// The same nine sheets stay mounted from the cover to the envelope.
export function createFlight(stage: HTMLElement) {
  const lines = stage.querySelectorAll<SVGPathElement>(".currents path");
  if (!lines.length) return;
  let w = 0,
    h = 0;
  const paper = stage.querySelector<HTMLElement>(".paper")!;
  let stops: Point[] = [],
    bends: Point[][] = [],
    sizes: number[] = [];
  function resize(width: number, height: number) {
    const mobile = width < 768;
    const point = (x: number, y: number): Point => [x * width, y * height];
    w = width;
    h = height;
    stops = [
      point(mobile ? 0.5 : 0.36, mobile ? 0.266 : 0.258),
      point(0.5, mobile ? 0.29 : 0.255),
      point(mobile ? 0.5 : 0.737, mobile ? 0.28 : 0.5),
      point(0.5, mobile ? 0.445 : 0.235),
      point(mobile ? 0.5 : 0.737, mobile ? 0.27 : 0.5),
    ];
    sizes = [
      mobile ? 0.62 : 0.59,
      mobile ? 0.61 : 0.52,
      1,
      mobile ? 0.36 : Math.min(0.43, (width * 0.104) / paper.offsetWidth),
      1,
    ];
    bends = [
      [point(0.92, 0.17), point(0.72, 0.68)],
      [point(0.1, 0.44), point(0.45, 0.76)],
      [point(0.83, 0.77), point(0.15, 0.5)],
      [point(0.19, 0.17), point(0.92, 0.23)],
    ];
  }
  function draw(p: number, time: number, tilt: number, pitch: number) {
    const i = Math.min(3, Math.floor(p));
    const u = clamp((p - i - 0.045) / 0.91);
    const t = ease(u);
    const [a, d] = [stops[i], stops[i + 1]],
      [b, c] = bends[i];
    const coord = (axis: 0 | 1) => cubic(a[axis], b[axis], c[axis], d[axis], t);
    const arc = Math.sin(t * Math.PI);

    const finish = ease(clamp((p - 3.58) / 0.39));
    const bank = (i % 2 === 0 ? 1 : -1) * arc;
    const mobile = w < 768;
    const sway = Math.sin(time * 1.48 + p * 2);
    const breath = Math.sin(time * 2.1);
    const size =
      mix(sizes[i], sizes[i + 1], t) * (1 - 0.11 * arc + 0.033 * breath);
    const roll =
      bank * 29 + Math.sin(2 * Math.PI * t) * 16 + tilt * 21 + sway * 5;
    const fan =
      (1 - finish) * (1 - 0.42 * arc) * (0.93 + 0.09 * Math.sin(time * 1.8));
    // A short tether keeps the pages near their landing even at the viewport edges.
    const reach = mobile ? 0.13 : 0.095;
    const x = coord(0) + w * (tilt * (reach + 0.16 * arc) + 0.014 * sway);
    const y =
      coord(1) +
      h * (pitch * ((mobile ? 0.026 : 0.048) + 0.14 * arc) + 0.009 * breath);
    paper.style.opacity = "1";
    paper.style.transform = `translate(-50%,-50%) translate3d(${x}px,${y}px,0) scale(${size}) rotate(${roll}deg) perspective(950px) rotateY(${tilt * 32 + bank * 43}deg) rotateX(${arc * 19 - pitch * 25}deg)`;

    // Animated pen strokes: two loose loops chase the fan and another
    // winds down the opposite edge. The control points never stop moving.
    const wave = (phase: number) => Math.sin(time * 1.12 + phase + p * 2.6);
    const loop = (offset: number) => {
      const a = wave(offset),
        b = wave(1.6 + offset);
      const cy = h * (0.29 + 0.09 * b + 0.08 * Math.sin(p * 2));
      const cx = w * (0.18 + 0.055 * a + 0.05 * tilt);
      const r = Math.min(w, h) * (0.136 + 0.033 * b);
      return `M-15 ${cy + r * 0.4} C${cx + r * 1.6} ${cy + r * a} ${cx} ${cy - r * 1.8} ${cx - r * 0.38} ${cy - r * 0.56}
      S${cx + r * 0.92} ${cy + r * 1.6} ${cx + r * 0.63} ${cy + r * 0.14}
      C${cx + r * 0.48} ${cy - r * 0.55} ${cx - r * 0.15} ${cy + r * 1.25} ${x} ${y}`;
    };
    lines[0].setAttribute("d", loop(0));
    lines[1].setAttribute("d", loop(0.24));
    const ey = h * (0.45 + 0.24 * wave(3)),
      ex = w * (0.88 + 0.06 * wave(2));
    const r = Math.min(w, h) * 0.15;
    lines[2].setAttribute(
      "d",
      `M${w + 15} ${ey - r * 2} C${ex - r} ${ey - r} ${ex + r} ${ey + r} ${ex} ${ey}
    S${w + r} ${ey - r} ${ex} ${ey + r}
    Q${ex - r * (1 + wave(4))} ${ey + r * 2} ${w + 18} ${h * 0.96}`,
    );
    lines[0].parentElement!.style.opacity = String(
      0.47 + 0.4 * (1 - ease(clamp(p * 2))) + 0.11 * arc,
    );
    const checkpoint = u <= 0 ? i : u >= 1 ? i + 1 : "flight";
    if (paper.dataset.checkpoint !== String(checkpoint))
      paper.dataset.checkpoint = String(checkpoint);
    return { fan, finish, bank };
  }
  return { draw, resize };
}
