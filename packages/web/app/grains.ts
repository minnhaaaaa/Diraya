// One set of grains moves between the time, evidence and voice scenes.
export function animateGrains(root: HTMLElement) {
  const canvas = root.querySelector("canvas")!;
  const context = canvas.getContext("2d");
  if (!context) return;
  const ctx = context;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const handoff = root.querySelector<HTMLElement>("#handoff")!;
  const calls = root.querySelector<HTMLElement>("#calls")!;
  const cards = Array.from(root.querySelectorAll("article"));
  const films = Array.from(root.querySelectorAll("figure"));
  const ink = getComputedStyle(root);
  const blue = ink.getPropertyValue("--blue"),
    paper = ink.getPropertyValue("--paper");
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
    // Layered sheets, with denser edges and horizontal rows of printed type.
    const sheet = i % 4,
      edge = i % 5;
    const px = edge === 0 ? Math.round(u) : u;
    const py = edge === 1 ? Math.round(v) : Math.round(v * 32) / 32;
    const sx = (px - 0.5) * 0.82,
      sy = (py - 0.5) * 0.59;
    const t = u * 2 - 1;
    return {
      x,
      y,
      z,
      a,
      v,
      stream,
      sx,
      sy,
      sheet,
      t,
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
    progress = 0,
    turnOffset = 0,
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
    const top = handoff.getBoundingClientRect().top;
    const callTop = calls.getBoundingClientRect().top;
    entry = reduce.matches
      ? 1
      : ease((vh - root.getBoundingClientRect().top) / vh);
    progress =
      ease((0.92 - top / vh) / 0.7) + ease((0.92 - callTop / vh) / 0.72);
    const positions = cards.map((c) => c.getBoundingClientRect().top);
    turnOffset = reduce.matches ? 0 : clamp(-top / (vh * 1.8)) * Math.PI;
    const filmTop = films[0].parentElement!.getBoundingClientRect().top;
    cards.forEach((card, i) => {
      const depth = reduce.matches
        ? 0
        : positions
            .slice(i + 1)
            .reduce(
              (s, y) => s + ease(1 - (y - positions[i]) / (vh * 0.62)),
              0,
            );
      card.style.transform = "scale(" + (1 - 0.047 * depth) + ")";
      card.style.filter = "brightness(" + (1 - 0.21 * depth) + ")";
    });
    films.forEach((film, i) => {
      const distance = reduce.matches
        ? 0
        : 1 - ease((1.1 - filmTop / vh) / 0.8);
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
    const still = reduce.matches;
    if (!still && canvas.getBoundingClientRect().bottom > 0)
      frame = requestAnimationFrame(draw);
    if (frame && now - last < 30) return;
    last = now;
    const time = still ? 0 : now * 0.001;
    const p = still ? Math.round(progress) : progress;
    const pages = clamp(p),
      voice = clamp(p - 1);
    const spread = sin(PI * (p % 1)) * 0.3 + (1 - entry) * 0.8;
    const turn =
      turnOffset + 0.52 + 0.14 * sin(time * 0.55) + 0.4 * (pages - 1);
    const c = cos(turn),
      s = sin(turn);
    ctx.clearRect(-w / 2, -h / 2, w, h);
    ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = blue;
    ctx.globalAlpha = 0.78;
    let bright = false;
    for (const g of grains) {
      if (!bright && g.size > 0.0034) {
        ctx.fillStyle = paper;
        ctx.globalAlpha = 0.8;
        bright = true;
      }
      const y = g.stream ? ((g.y + 0.5 + time * 0.45) % 1) * 0.48 : g.y;
      const shimmer = 0.01 * sin(time * 1.4 + g.a + y * 6);
      const hx = g.x + shimmer + 0.13 * y;
      const hy = y - g.z * 0.2;
      const dx = c * g.sx - s * g.sy;
      const dy =
        (s * g.sx + c * g.sy) * 0.47 +
        (g.sheet - 1.5) * (0.145 + 0.02 * sin(time)) +
        0.006 * g.noise;
      let x = hx + (dx - hx) * pages;
      let yy = hy + (dy - hy) * pages;
      if (voice) {
        const t = g.t;
        const envelope = Math.exp(-4 * t * t);
        const wave =
          sin(10 * t - time * 1.3 + g.v * 3) *
          (0.65 + 0.35 * cos(14 * t + time));
        x += (t * 0.57 - x) * voice;
        yy += (0.42 * envelope * wave + g.noise * 0.025 - yy) * voice;
      }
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
  const resize = new ResizeObserver(refresh);
  resize.observe(root);
  resize.observe(canvas);
  window.addEventListener("scroll", refresh, { passive: true });
  reduce.addEventListener("change", refresh);
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    resize.disconnect();
    window.removeEventListener("scroll", refresh);
    reduce.removeEventListener("change", refresh);
  };
}
