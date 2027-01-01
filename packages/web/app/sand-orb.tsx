import { useEffect, useRef } from "react";
import { isLight, onTheme } from "./theme";

// A tilted shell of sand. Neighbouring latitudes shear past one another,
// folding the surface into ridges as the shell turns.
export function SandOrb() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const context = canvas.getContext("2d");
    if (!context) return;
    const ctx = context;
    const style = getComputedStyle(canvas);
    const { sin, cos, PI } = Math;
    let seed = 816;
    const random = () =>
      (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    const grains = Array.from({ length: 18500 }, (_, i) => {
      const y = random() * 2 - 1;
      const lat = Math.asin(y);
      const a = random() * PI * 2;
      const dust = i % 10 === 0;
      return {
        lat,
        a,
        speed: 0.19 + 0.14 * cos(4 * lat),
        depth: 1 + (random() - 0.5) * (dust ? 0.35 : 0.035),
        scatter: random() - 0.5,
        size: 0.7 + 1.65 * random() ** 4,
        bright: i % 6 === 0,
      };
    });
    let frame = 0,
      visible = false,
      last = -100,
      start = 0;
    const parent = canvas.parentElement!;
    function draw(now: number) {
      frame = 0;
      if (!visible) return;
      const moving = parent.hasAttribute("data-motion");
      if (moving) frame = requestAnimationFrame(draw);
      if (moving && now - last < 30) return;
      last = now;
      if (!start) start = now;
      const t = moving ? (now - start) * 0.001 : 0;
      const spread = moving ? Math.max(0, 1 - t / 1.65) ** 3 : 0;
      const side = canvas.width,
        r = side * 0.402;
      const angle = -0.48 + 0.16 * sin(t * 0.48);
      const c = cos(angle),
        s = sin(angle);
      ctx.clearRect(0, 0, side, side);
      ctx.setTransform(c, s, -s, c, side / 2, side / 2);
      ctx.globalCompositeOperation = isLight() ? "source-over" : "lighter";
      const colors = ["--blue", "--sand"].map((c) => style.getPropertyValue(c));
      const count = side < 480 ? 8500 : grains.length;
      for (let i = 0; i < count; i++) {
        const g = grains[i];
        const a = g.a + t * g.speed;
        const wave = sin(12 * g.lat + 2 * a - t * 0.72 + 2 * sin(a + t * 0.28));
        const lat =
          g.lat +
          cos(g.lat) *
            (0.116 * wave + 0.17 * sin(3 * a + 3 * g.lat + t * 0.33));
        const radius =
          g.depth + 0.018 * wave + 0.012 * sin(4 * a + lat * 6 - t * 0.6);
        const ring = radius * cos(lat);
        const z = ring * sin(a);
        const x = ring * cos(a) + spread * g.scatter;
        const y = radius * sin(lat) + spread * sin(g.a) * 0.54;
        const size = g.size * Math.max(side / 455, 1.05);
        ctx.globalAlpha = 0.72 + 0.26 * z;
        ctx.fillStyle = colors[Number(g.bright)];
        ctx.fillRect(x * r, y * r, size, size);
      }
      ctx.resetTransform();
    }
    function request() {
      if (visible && !frame) frame = requestAnimationFrame(draw);
    }
    const resize = new ResizeObserver(() => {
      const pixels = Math.round(
        canvas.clientWidth * Math.min(2, devicePixelRatio),
      );
      canvas.width = canvas.height = pixels;
      request();
    });
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) request();
      else {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    });
    const mode = new MutationObserver(request);
    mode.observe(parent, { attributeFilter: ["data-motion"] });
    const stopTheme = onTheme(request);
    observer.observe(canvas);
    resize.observe(canvas);
    return () => {
      cancelAnimationFrame(frame);
      stopTheme();
      resize.disconnect();
      observer.disconnect();
      mode.disconnect();
    };
  }, []);
  return <canvas ref={ref} className="sand-orb" aria-hidden />;
}
