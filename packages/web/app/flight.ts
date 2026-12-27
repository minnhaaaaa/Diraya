type Point = [number, number];
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const ease = (t: number) => t * t * (3 - 2 * t);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

// All coordinates are relative to the sticky stage. Evaluating the same
// cubic for the plane and its trail keeps both reversible on manual scroll.
function cubic(a: number, b: number, c: number, d: number, t: number) {
  const s = 1 - t;
  return s * s * s * a + 3 * s * s * t * b + 3 * s * t * t * c + t * t * t * d;
}

export function createFlight(stage: HTMLElement) {
  const svg = stage.querySelector<SVGSVGElement>(".airspace");
  if (!svg) return;
  const ink = stage.querySelector<SVGSVGElement>(".flight")!;
  const aircraft = svg.querySelector<SVGGElement>(".aircraft")!;
  const fan = svg.querySelector<SVGGElement>(".flying-pages")!;
  const leaves = Array.from(fan.children);
  const wake = svg.querySelector<SVGPathElement>(".wake")!;
  const landing = svg.querySelector<SVGGElement>(".landing")!;
  let stops: Point[] = [],
    bends: Point[][] = [],
    large = 1,
    small = 1;

  function resize(width: number, height: number) {
    const mobile = width < 768;
    const box = ink.getBoundingClientRect(),
      cover = ink.parentElement!.getBoundingClientRect();
    large = Math.min(box.width / 760, box.height / 340);
    small = Math.min(width * 0.16, height * 0.115, 104) / 340;
    const origin: Point = [
      box.left - cover.left + box.width / 2 + 155 * large,
      box.top - cover.top + box.height / 2 - 15 * large,
    ];
    const point = (x: number, y: number): Point => [x * width, y * height];
    stops = [
      origin,
      point(0.5, mobile ? 0.32 : 0.19),
      point(mobile ? 0.5 : 0.74, mobile ? 0.17 : 0.22),
      point(0.5, mobile ? 0.47 : 0.235),
      point(mobile ? 0.5 : 0.74, mobile ? 0.2 : 0.29),
    ];
    bends = [
      [point(0.76, 0.05), point(0.94, 0.55)],
      [point(0.08, 0.31), point(0.36, 0.88)],
      [point(0.98, 0.58), point(0.14, 0.8)],
      [point(0.08, 0.16), point(0.94, 0.04)],
    ];
  }

  function draw(p: number, time: number, tilt: number, still: boolean) {
    const i = Math.min(3, Math.floor(p));
    // Hold each landing while the corresponding text is in focus.
    const t = ease(
      clamp((p - i - (i === 0 ? 0 : 0.19)) / (i === 0 ? 0.87 : 0.63)),
    );
    const start = stops[i],
      end = stops[i + 1],
      [b, c] = bends[i];
    const point = (u: number): Point => [
      cubic(start[0], b[0], c[0], end[0], u),
      cubic(start[1], b[1], c[1], end[1], u),
    ];
    const [x, y] = point(t);
    const launch = i === 0 ? ease(clamp(t * 3)) : 1;
    const bank = Math.sin(t * Math.PI);
    const [dx, dy] = point(t + 0.001);
    const heading = (Math.atan2(dy - y, dx - x) * 180) / Math.PI + 38;
    // On left turns, roll all the way around without crossing the atan2 seam.
    const angle =
      i === 0 || i === 2
        ? -4 + 360 * ease(t) - 45 * Math.sin(2 * Math.PI * t) * bank
        : mix(-4, heading, bank * bank);
    const size = mix(large, small, launch) * (1 + 0.38 * bank);
    const drift = (tilt * 26 + Math.sin(time) * 5) * (1 - launch);
    const lift = Math.sin(time * 1.5) * 5 * (1 - launch);
    aircraft.setAttribute(
      "transform",
      `translate(${x + drift} ${y + lift}) rotate(${angle}) scale(${size} ${size * (1 - 0.36 * bank)}) translate(-535 -155)`,
    );
    aircraft.style.setProperty("--wing", `rgba(110,96,238,${launch * 0.96})`);
    // Fold the paper fan back into the plane as it touches down.
    const spread = launch * ease(clamp(bank * 1.7));
    fan.setAttribute(
      "transform",
      `translate(495 198) rotate(51) scale(${spread})`,
    );
    fan.style.opacity = String(spread);
    if (spread > 0) {
      leaves.forEach((leaf, index) => {
        const turn =
          (index - 3) * spread * 17 + Math.sin(t * 18 + index * 0.4) * 4;
        leaf.setAttribute("transform", `rotate(${turn})`);
      });
    }
    const inFlight = t > 0 && t < 1;
    if (inFlight && !still) {
      const tail = Math.max(0, t - 0.32);
      const path = Array.from({ length: 26 }, (_, j) =>
        point(mix(tail, t, j / 25)).join(" "),
      ).join(" L");
      wake.setAttribute("d", "M" + path);
      wake.style.opacity = String(Math.min(1, bank * 2));
    } else wake.style.opacity = "0";
    const stop = t < 0.5 ? i : i + 1;
    const [sx, sy] = stops[stop];
    landing.setAttribute("transform", `translate(${sx} ${sy + small * 119})`);
    landing.style.opacity = stop === 0 ? "0" : String(1 - clamp(bank * 3));
    aircraft.dataset.checkpoint = inFlight ? "flight" : String(stop);
  }
  return { draw, resize };
}
