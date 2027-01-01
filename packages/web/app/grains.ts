import { isLight, onTheme } from "./theme";

// The hourglass assembles as the savings figure enters.
export function animateGrains(root: HTMLElement) {
  const canvas = root.querySelector("canvas")!;
  const context = canvas.getContext("2d");
  if (!context) return;
  const ctx = context;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const isStill = () =>
    !!root.closest(".motion-reduced") ||
    (reduce.matches && !root.closest(".motion-enabled"));
  const films = Array.from(root.querySelectorAll("figure"));
  const ink = getComputedStyle(canvas);
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const ease = (v: number) => clamp(v) ** 2 * (3 - 2 * clamp(v));
  const { sin, cos, PI } = Math;
  let seed = 816;
  const random = () =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const grains = Array.from({ length: 14500 }, (_, i) => {
    const u = random(),
      v = random(),
      a = random() * PI * 2;
    // A turned glass profile with a lip, two bulbs and a stream through the neck.
    const y = i % 9 === 0 ? Math.sign(u - 0.5) * 0.5 : u - 0.5;
    const radius = 0.014 + 0.345 * Math.pow(sin(Math.abs(y) * PI * 0.91), 1.45);
    const stream = i % 12 === 0;
    const x = stream ? (v - 0.5) * 0.022 : radius * cos(a);
    const z = stream ? 0 : radius * sin(a);
    return {
      x,
      y,
      z,
      a,
      v,
      stream,

      noise: random() - 0.5,
      size: 0.0012 + random() ** 3 * 0.0029,
    };
  }).sort((a, b) => a.size - b.size);
  let frame = 0,
    dirty = true,
    last = -100;
  let w = 0,
    h = 0,
    scale = 1,
    entry = 0;
  function layout() {
    const rect = canvas.getBoundingClientRect();
    w = rect.width;
    h = rect.height;
    const dpr = Math.min(2, devicePixelRatio);
    if (
      canvas.width !== Math.round(w * dpr) ||
      canvas.height !== Math.round(h * dpr)
    ) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    scale = Math.min(w * 0.86, h * 0.82);
    ctx.setTransform(dpr, 0, 0, dpr, (w * dpr) / 2, (h * dpr) / 2);
    const vh = innerHeight;
    entry = isStill() ? 1 : ease((vh - root.getBoundingClientRect().top) / vh);
    const filmTop = films[0].parentElement!.getBoundingClientRect().top;
    films.forEach((film, i) => {
      const distance = isStill() ? 0 : 1 - ease((1.1 - filmTop / vh) / 0.8);
      film.style.transform =
        "translateX(" +
        (i ? 1 : -1) * distance * 40 +
        "%) rotate(" +
        (i ? 1 : -1) * distance * 10 +
        "deg)";
    });
  }
  function draw(now: number) {
    frame = 0;
    if (dirty) {
      layout();
      dirty = false;
    }
    const still = isStill();
    if (!still && canvas.getBoundingClientRect().bottom > 0)
      frame = requestAnimationFrame(draw);
    if (frame && now - last < 30) return;
    last = now;
    const time = still ? 0 : now * 0.001;
    const spread = (1 - entry) * 0.8;
    ctx.clearRect(-w / 2, -h / 2, w, h);
    ctx.globalCompositeOperation = isLight() ? "source-over" : "lighter";
    ctx.fillStyle = ink.getPropertyValue("--blue");
    ctx.globalAlpha = 0.78;
    let bright = false;
    for (const g of grains) {
      if (!bright && g.size > 0.0034) {
        ctx.fillStyle = ink.getPropertyValue("--sand");
        ctx.globalAlpha = 0.8;
        bright = true;
      }
      const y = g.stream ? ((g.y + 0.5 + time * 0.45) % 1) * 0.48 : g.y;
      const shimmer = 0.01 * sin(time * 1.4 + g.a + y * 6);
      const hx = g.x + shimmer + 0.13 * y;
      const hy = y - g.z * 0.2;
      const x = hx,
        yy = hy;
      const size = g.size * Math.max(385, scale);
      ctx.fillRect(
        (x + spread * g.noise) * scale,
        (yy + spread * (g.v - 0.5)) * scale,
        size,
        size,
      );
    }
  }
  let active = false;
  function refresh() {
    dirty = true;
    if (active && !frame) frame = requestAnimationFrame(draw);
  }
  const observer = new IntersectionObserver(([item]) => {
    active = item.isIntersecting;
    if (active) refresh();
    else {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  });
  observer.observe(root);
  const mode = new MutationObserver(refresh);
  if (root.parentElement?.parentElement)
    mode.observe(root.parentElement.parentElement, {
      attributeFilter: ["class"],
    });
  const stopTheme = onTheme(refresh);
  const resize = new ResizeObserver(refresh);
  resize.observe(root);
  resize.observe(canvas);
  window.addEventListener("scroll", refresh, { passive: true });
  reduce.addEventListener("change", refresh);
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    mode.disconnect();
    stopTheme();
    resize.disconnect();
    window.removeEventListener("scroll", refresh);
    reduce.removeEventListener("change", refresh);
  };
}
