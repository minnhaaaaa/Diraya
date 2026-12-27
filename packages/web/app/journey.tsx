"use client";
import { useEffect, useRef, useState } from "react";

const clamp = (x: number) => Math.max(0, Math.min(1, x));
function smooth(x: number) {
  const t = clamp(x);
  return t * t * (3 - 2 * t);
}
const lines = ["YOUR KNOWLEDGE", "YOUR PEOPLE", "ONE BRAIN"];
export function Journey() {
  return (
    <div className="world" aria-hidden>
      <div className="poster">
        {lines.map((line) => (
          <svg key={line} viewBox="0 0 1000 71" preserveAspectRatio="none">
            <text
              x="0"
              y="70"
              textLength="1000"
              lengthAdjust="spacingAndGlyphs"
            >
              {line}
            </text>
          </svg>
        ))}
      </div>
      <div className="verbs">
        {["FIND", "SHARE", "VERIFY"].map((word) => (
          <svg key={word} viewBox="0 0 1000 71" preserveAspectRatio="none">
            <text
              x="0"
              y="70"
              textLength="1000"
              lengthAdjust="spacingAndGlyphs"
            >
              {word}
            </text>
          </svg>
        ))}
      </div>
      {Array.from({ length: 6 }, (_, i) => (
        <div
          key={i}
          className="print"
          style={{
            backgroundPosition: (i % 3) * 50 + "% " + (i < 3 ? 0 : 100) + "%",
          }}
        />
      ))}
      <div className="paper">
        {Array.from({ length: 9 }, (_, i) => (
          <div key={i} className="leaf">
            <b />
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
          </div>
        ))}
        <div className="envelope">
          <div />
          <b />
        </div>
        <svg viewBox="0 0 100 100" className="seal">
          <circle cx="50" cy="50" r="50" />
          <path
            d="M24 50L44 70L78 32"
            fill="none"
            stroke="black"
            strokeWidth="10"
            pathLength="1"
            strokeDasharray="1"
          />
        </svg>
      </div>
    </div>
  );
}

// Each row maps its left and right edges to the adjoining folds, with
// perspective division so neighboring words get larger as they come forward.
function fold(
  row: SVGSVGElement,
  width: number,
  height: number,
  top: number,
  end: number,
  left: number,
  right: number,
) {
  const ratio = left / right;
  row.style.transform =
    "matrix3d(" +
    [
      ratio,
      (end * ratio - top) / width,
      0,
      (ratio - 1) / width,
      0,
      left / height,
      0,
      0,
      0,
      0,
      1,
      0,
      0,
      top,
      0,
      1,
    ].join(",") +
    ")";
}

export function animate(
  stage: HTMLElement,
  changed: (scene: number, past: boolean) => void,
) {
  const poster = stage.querySelector<HTMLElement>(".poster")!;
  const rows = poster.querySelectorAll("svg");
  const verbs = stage.querySelectorAll<SVGSVGElement>(".verbs svg");
  const prints = stage.querySelectorAll<HTMLElement>(".print");
  const paper = stage.querySelector<HTMLElement>(".paper")!;
  const leaves = stage.querySelectorAll<HTMLElement>(".leaf");
  const seal = stage.querySelector<SVGElement>(".seal")!;
  const envelope = stage.querySelector<HTMLElement>(".envelope")!;
  const copy = stage.querySelector<HTMLElement>(".copy")!;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let width = 0,
    height = 0,
    w = 0,
    h = 0,
    progress = 0,
    target = 0,
    mouse = 0,
    tilt = 0,
    frame = 0,
    last = 0;
  function resize() {
    width = stage.offsetWidth;
    height = stage.offsetHeight;
    w = poster.offsetWidth;
    h = poster.offsetHeight;
    scroll();
  }
  function scroll() {
    target = Math.max(0, window.scrollY / height);
    if (!frame) frame = requestAnimationFrame(draw);
  }
  function point(e: PointerEvent) {
    if (e.pointerType === "mouse") mouse = e.clientX / width - 0.5;
  }
  function draw(now: number) {
    const dt = Math.min(80, now - last);
    last = now;
    const still = motion.matches;
    progress = still
      ? target
      : progress + (target - progress) * (1 - Math.exp(-dt / 72));
    if (Math.abs(progress - target) < 0.001) progress = target;
    const p = Math.min(4, still ? Math.round(progress) : progress);
    const scene = Math.max(0, Math.round(p) - 1);
    changed(scene, progress > 4.2);
    const time = still ? 0 : now * 0.001;
    tilt = still ? 0 : tilt + (mouse - tilt) * 0.07;
    const mobile = width < 768;
    const unfold = smooth(p);
    const a = 0.059 + 0.014 * Math.sin(time * 0.84) + tilt * 0.034;
    const bias = a * (1 - unfold * 1.7);
    const L = [0, 0.333 - bias, 0.667 + bias, 1],
      R = [0, 0.333 + bias, 0.667 - bias, 1];
    rows.forEach((row, i) =>
      fold(
        row,
        w,
        h,
        L[i] * h,
        R[i] * h,
        (L[i + 1] - L[i] - 0.012) * h,
        (R[i + 1] - R[i] - 0.012) * h,
      ),
    );
    poster.style.transform = "translateY(" + -p * height * 0.92 + "px)";
    verbs.forEach((verb, i) => {
      const delta = p - i - 1.5;
      const visibility = 1 - smooth((Math.abs(delta) - 0.025) / 0.19);
      verb.style.opacity = String(visibility);
      verb.style.transform =
        "translateX(" +
        delta * (i === 1 ? 95 : -95) +
        "%) scaleY(" +
        (0.7 + 0.3 * visibility) +
        ")";
    });
    const gather = smooth(p - 1),
      pair = smooth(p - 2),
      finish = smooth(p - 3);
    // Gallery coordinates are relative to the lens centre. The two portraits
    // stay in the same scene as the camera travels past the outer prints.
    const places = mobile
      ? [
          [16, 21],
          [44, 18],
          [84, 24],
          [77, 74],
          [42, 78],
          [9, 72],
        ]
      : [
          [11, 33],
          [29, 20],
          [85, 26],
          [74, 77],
          [24, 80],
          [93, 65],
        ];
    prints.forEach((print, i) => {
      const side = i === 1 ? -1 : 1;
      const portrait = i === 1 || i === 3;
      const [x, y] = places[i];
      const depth = 1 + gather * (portrait ? 2.6 : 3.2);
      const reach = portrait ? pair : 0;
      const tx =
        (x - 50) * depth * (1 - reach) + side * (mobile ? 23 : 35) * reach;
      const ty = (y - 50) * depth * (1 - reach) + (mobile ? -23 : 0) * reach;
      const scale =
        (1 + gather * 0.95) * (1 - reach) + (mobile ? 1.25 : 1.6) * reach;
      const rise = Math.max(0, 1 - p) * (1.12 + i * 0.08);
      const arc =
        Math.sin(Math.PI * unfold) * (mobile ? 28 : 19) * (x < 50 ? -1 : 1);
      print.style.transform =
        "translate(-50%,-50%) translate3d(" +
        (((tx + arc) * (1 + finish * 1.6) * width) / 100 + tilt * (i + 2) * 6) +
        "px," +
        ((ty / 100 + rise) * height + Math.sin(time * 0.65 + i) * 8) +
        "px,0) rotateY(" +
        (tilt * 8 + side * (gather - pair) * 35) +
        "deg) scale(" +
        scale +
        ")";
      print.style.opacity = String(
        smooth(p * 3) *
          (1 - finish) *
          (1 - 0.92 * smooth((gather - pair - 0.55) * 2.3)),
      );
    });
    const appear = smooth((p - 1.08) / 0.78);
    const fan = 1 - pair;
    const anchor = mobile ? 0 : width * 0.237;
    paper.style.transform =
      "translate(-50%,-50%) translate(" +
      anchor * (1 - pair * 2 + finish * 2) +
      "px," +
      ((mobile ? -height * 0.23 : 0) +
        (1 - appear) * height * 0.6 +
        Math.sin(time) * 6) +
      "px) scale(" +
      appear *
        (1 - pair + finish + 0.28 * Math.sin(Math.PI * (pair - finish))) +
      ") rotateY(" +
      (tilt * 15 + fan * 12) +
      "deg)";
    leaves.forEach((leaf, i) => {
      const turn =
        (i - 4) * (fan * 9 + finish * 0.36) +
        fan * 3 * Math.sin(time * 1.3 + i * 0.45);
      leaf.style.transform =
        "rotate(" +
        turn +
        "deg) translateY(" +
        ((8 - i) * -1.2 + finish * 7) +
        "%) rotateX(" +
        finish * 12 +
        "deg)";
    });
    envelope.style.transform = "translateY(" + (1 - finish) * 95 + "%)";
    envelope.style.opacity = String(finish);
    seal.style.transform = "scale(" + smooth((p - 3.55) * 3) + ")";
    seal.querySelector("path")!.style.strokeDashoffset = String(
      1 - smooth((p - 3.77) * 5),
    );
    const distance = p < 1 ? 0 : p - Math.round(p);
    const fade = smooth((Math.abs(distance) - 0.21) / 0.19);
    copy.style.opacity = String(1 - fade);
    copy.style.transform =
      "translate(-50%,-50%) translateY(" + -distance * height * 0.24 + "px)";
    copy.style.top =
      p <= 1.5
        ? (mobile ? 74 : 79) - (mobile ? 24 : 29) * unfold + "%"
        : mobile
          ? "68%"
          : "49%";
    copy.style.left = !mobile && (scene === 1 || scene === 3) ? "26%" : "50%";
    stage.style.setProperty("--travel", String(0.03 + (0.97 * p) / 4));
    frame = 0;
    if (!still && progress < 5 && !document.hidden)
      frame = requestAnimationFrame(draw);
  }
  resize();
  progress = target;
  window.addEventListener("scroll", scroll);
  window.addEventListener("resize", resize);
  window.addEventListener("pointermove", point);
  motion.addEventListener("change", scroll);
  document.addEventListener("visibilitychange", scroll);
  return () => {
    cancelAnimationFrame(frame);
    window.removeEventListener("scroll", scroll);
    window.removeEventListener("resize", resize);
    window.removeEventListener("pointermove", point);
    motion.removeEventListener("change", scroll);
    document.removeEventListener("visibilitychange", scroll);
  };
}

export function Sound() {
  const button = useRef<HTMLButtonElement>(null);
  const mix = useRef<{ ctx: AudioContext; gains: GainNode[] } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState(false);
  function balance() {
    const engine = mix.current;
    if (!engine) return;
    const position =
      window.scrollY /
      document.querySelector<HTMLElement>(".stage")!.offsetHeight;
    const travel = Math.max(0, Math.min(3, position - 1));
    engine.gains.forEach(({ gain }, i) => {
      const weight = 1 - smooth(Math.abs(i - travel));
      gain.setTargetAtTime(
        Math.sqrt(weight) * 0.54 * (1 - 0.75 * smooth(position - 4)),
        engine.ctx.currentTime,
        0.15,
      );
    });
  }
  useEffect(() => {
    window.addEventListener("scroll", balance);
    window.addEventListener("resize", balance);
    return () => {
      window.removeEventListener("scroll", balance);
      window.removeEventListener("resize", balance);
      void mix.current?.ctx.close();
      mix.current = null;
    };
  }, []);
  async function toggle() {
    const tracks = Array.from(button.current!.querySelectorAll("audio"));
    if (playing) {
      tracks.forEach((t) => t.pause());
      setPlaying(false);
      return;
    }
    setError(false);
    try {
      if (!mix.current) {
        const ctx = new AudioContext();
        const gains = tracks.map((t) => {
          const gain = ctx.createGain();
          gain.gain.value = 0;
          ctx
            .createMediaElementSource(t)
            .connect(gain)
            .connect(ctx.destination);
          return gain;
        });
        mix.current = { ctx, gains };
      }
      void mix.current.ctx.resume();
      balance();
      await Promise.all(tracks.map((t) => t.play()));
      setPlaying(true);
    } catch {
      tracks.forEach((t) => t.pause());
      setError(true);
    }
  }
  return (
    <button
      ref={button}
      aria-label="Sound"
      aria-pressed={playing}
      onClick={toggle}
      className="sound flex items-center gap-3 min-h-11"
    >
      {[0, 1, 2, 3].map((i) => (
        <audio key={i} preload="none" loop src={"/score-" + i + ".mp3"} />
      ))}
      <span className="wave" aria-hidden>
        {[6, 13, 20, 10, 16, 7].map((h, i) => (
          <i key={i} style={{ height: h, animationDelay: i * 0.16 + "s" }} />
        ))}
      </span>
      <span className={error ? "" : "hidden sm:inline"}>
        {error ? "Retry audio" : playing ? "Sound on" : "Sound off"}
      </span>
    </button>
  );
}
