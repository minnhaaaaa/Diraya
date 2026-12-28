"use client";
import { useEffect, useRef, useState, useImperativeHandle } from "react";

import { makeRibbon } from "./ribbon";
import { createFlight } from "./flight";
const clamp = (x: number) => Math.max(0, Math.min(1, x));
function smooth(x: number) {
  const t = clamp(x);
  return t * t * (3 - 2 * t);
}

export function Journey({ folio }: { folio: boolean }) {
  return (
    <div className="world" aria-hidden>
      {folio ? (
        <>
          <div className="architecture" />
          <svg className="currents" aria-hidden>
            <path strokeWidth="1.65" />
            <path />
            <path strokeWidth="1.35" />
          </svg>
        </>
      ) : (
        <>
          <canvas className="ribbon" />
          <svg
            className="thread"
            viewBox="0 0 1000 600"
            preserveAspectRatio="none"
          >
            {Array.from({ length: 12 }, (_, i) => (
              <path key={i} />
            ))}
          </svg>
        </>
      )}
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
      {!folio &&
        [0, 2, 4, 5].map((i) => (
          <div
            key={i}
            className="print"
            style={{
              backgroundPosition: (i % 3) * 50 + "% " + (i < 3 ? 0 : 100) + "%",
            }}
          />
        ))}
      {folio ? (
        <>
          <div className="colleague" />
          <div className="colleague" />
        </>
      ) : (
        <>
          <canvas className="colleague" />
          <canvas className="colleague" />
        </>
      )}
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

// The loose outer strands follow the same pointer and scroll timeline.
function weave(
  paths: NodeListOf<SVGPathElement>,
  time: number,
  tilt: number,
  pitch: number,
  mobile: boolean,
  reveal: number,
) {
  const center = 204;
  const focus = 500 + tilt * 190;
  const phase = time * 0.86 + reveal * 4;
  paths.forEach((path, i) => {
    const t = i / (paths.length - 1);
    const wave = Math.sin(phase + t * 3.9);
    const edge = mobile ? 210 : 244;
    const dip = center + wave * 19 + pitch * 58;
    const spread = (t - 0.5) * (mobile ? 76 : 155);
    const lift = Math.cos(phase * 0.75 + t * 3) * 63;
    path.setAttribute(
      "d",
      `M-10 ${edge + spread + lift} C180 ${edge - spread * 1.8 + lift} ${focus - 165} ${dip + spread - wave * 82} ${focus} ${dip}
   S800 ${edge + spread * 1.7 - lift} 1010 ${edge - spread + lift}`,
    );
  });
}

export function animate(
  stage: HTMLElement,
  changed: (scene: number, past: boolean) => void,
) {
  const flight = createFlight(stage);
  const cover = stage.querySelector<HTMLElement>(".cover");
  const architecture = stage.querySelector<HTMLElement>(".architecture");
  const canvas = stage.querySelector<HTMLCanvasElement>(".ribbon");
  const ribbon = canvas ? makeRibbon(canvas) : null;
  const thread = stage.querySelector<SVGSVGElement>(".thread");
  const strands = thread?.querySelectorAll("path");
  const verbs = stage.querySelectorAll<SVGSVGElement>(".verbs svg");
  const prints = stage.querySelectorAll<HTMLElement>(".print");
  const colleagues = stage.querySelectorAll<HTMLElement>(".colleague");
  const companions = Array.from(colleagues, (el) =>
    el instanceof HTMLCanvasElement ? makeRibbon(el, true) : null,
  );
  const paper = stage.querySelector<HTMLElement>(".paper")!;
  const leaves = stage.querySelectorAll<HTMLElement>(".leaf");
  const seal = stage.querySelector<SVGElement>(".seal")!;
  const envelope = stage.querySelector<HTMLElement>(".envelope")!;
  const copy = stage.querySelector<HTMLElement>(".copy")!;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let width = 0,
    height = 0,
    progress = 0,
    target = 0,
    mouse = 0,
    mouseY = 0,
    pitch = 0,
    tilt = 0,
    frame = 0,
    last = 0;
  function resize() {
    width = stage.offsetWidth;
    height = stage.offsetHeight;

    flight?.resize(width, height);
    ribbon?.resize(width, height);
    companions.forEach((loop, i) =>
      loop?.resize(colleagues[i].offsetWidth, colleagues[i].offsetHeight),
    );
    scroll();
  }
  function scroll() {
    target = Math.max(0, window.scrollY / height);
    if (!frame) frame = requestAnimationFrame(draw);
  }
  function point(e: PointerEvent) {
    if (flight || e.pointerType === "mouse") {
      mouse = e.clientX / width - 0.5;
      mouseY = e.clientY / height - 0.5;
    }
  }
  function draw(now: number) {
    const dt = Math.min(80, now - last);
    last = now;
    const still = motion.matches && !stage.closest(".motion-enabled");
    progress = still
      ? target
      : progress + (target - progress) * (1 - Math.exp(-dt / 72));
    if (Math.abs(progress - target) < 0.001) progress = target;
    const p = Math.min(4, still ? Math.round(progress) : progress);
    const scene = Math.max(0, Math.round(p) - 1);
    changed(scene, progress > 4.2);
    const time = still ? 0 : now * 0.001;
    const follow = 1 - Math.exp(-dt / 135);
    tilt = still ? 0 : tilt + (mouse - tilt) * follow;
    pitch = still ? 0 : pitch + (mouseY - pitch) * follow;
    const mobile = width < 768;
    const unfold = smooth(p);
    if (canvas && ribbon) {
      canvas.style.opacity = String(1 - smooth((p - 0.27) / 0.64));
      if (p < 0.92) ribbon.draw(time, tilt, pitch, unfold);
    }
    if (thread && strands) {
      thread.style.opacity = String(0.42 * (1 - smooth((p - 0.18) / 0.92)));
      if (p < 1.4) weave(strands, time, tilt, pitch, mobile, unfold);
    }
    if (cover && architecture) {
      cover.style.transform = "translateY(" + -Math.min(1, p) * height + "px)";
      architecture.style.transform =
        "translateY(" +
        (1 - unfold) * height * 0.35 +
        "px) scale(" +
        (1.02 + p * 0.12 + ")");
      architecture.style.opacity = String(
        smooth((p - 0.28) / 0.65) * (1 - smooth((p - 1) / 0.6)),
      );
      const front = p < 0.91;
      if (cover.inert !== !front) cover.inert = !front;
      stage.classList.toggle("at-cover", front);
    }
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
    const places = mobile
      ? [
          [20, 23],
          [76, 21],
          [26, 78],
          [83, 76],
        ]
      : [
          [14, 32],
          [78, 23],
          [25, 79],
          [88, 67],
        ];
    prints.forEach((print, i) => {
      const [x, y] = places[i];
      const side = x < 50 ? -1 : 1;
      const depth = 1 + gather * 3.2;
      const tx =
        (x - 50) * width * 0.01 * depth * (1.75 - 0.75 * unfold) + tilt * 36;
      const ty =
        (y - 50) * height * 0.01 * depth * (2.5 - 1.5 * unfold) +
        Math.sin(time * 0.85 + i) * 7 +
        pitch * 18;
      const scale = 0.45 + 0.55 * unfold + gather * 0.95;
      print.style.transform = `translate(-50%,-50%) translate3d(${tx}px,${ty}px,0) rotateY(${tilt * 8 + side * gather * 35}deg) scale(${scale})`;
      print.style.opacity = String(
        smooth((p - 0.24) / 0.53) * (1 - smooth((gather - 0.55) / 0.4)),
      );
    });
    colleagues.forEach((member, i) => {
      const side = i === 0 ? -1 : 1;
      const distance = 1 - pair + finish;
      const x =
        side * width * ((mobile ? 0.23 : 0.35) + distance * 0.58) + tilt * 14;
      const y = (mobile ? -height * 0.23 : 0) + Math.sin(time * 0.8 + i) * 6;
      if (distance < 1)
        companions[i]?.draw(time + i * 3, tilt * side, pitch, 0);
      member.style.opacity = String(1 - distance);
      member.style.transform = `translate(-50%,-50%) translate(${x}px,${y}px) rotate(${side * distance * 12}deg) scale(${1 - distance * 0.28})`;
    });
    const travel = flight?.draw(p, time, tilt, pitch);
    const fan = travel?.fan ?? 1 - pair;
    const foldIntoEnvelope = travel?.finish ?? finish;
    if (!travel) {
      const appear = smooth((p - 1.08) / 0.78);
      const x = (mobile ? 0 : width * 0.237) * (1 - pair * 2 + finish * 2);
      const y =
        (mobile ? -height * 0.23 : 0) +
        (1 - appear) * height * 0.6 +
        Math.sin(time) * 6;
      const scale =
        appear *
        (1 - pair + finish + 0.28 * Math.sin(Math.PI * (pair - finish)));
      paper.style.transform = `translate(-50%,-50%) translate(${x}px,${y}px) scale(${scale}) rotateY(${tilt * 15 + fan * 12}deg)`;
    }
    leaves.forEach((leaf, i) => {
      const turn =
        (i - 4) * (fan * 9 + foldIntoEnvelope * 0.36) +
        (travel?.bank ?? 0) * 5 * Math.sin(i * 0.65 + time * 2) +
        fan * (travel ? 5 : 3) * Math.sin(time * 1.3 + i * 0.45);
      leaf.style.transform =
        "rotate(" +
        turn +
        "deg) translateY(" +
        ((8 - i) * -1.2 + foldIntoEnvelope * 7) +
        "%) rotateX(" +
        foldIntoEnvelope * 12 +
        "deg)";
    });
    envelope.style.transform =
      "translateY(" + (1 - foldIntoEnvelope) * 95 + "%)";
    envelope.style.opacity = String(foldIntoEnvelope);
    seal.style.transform = "scale(" + smooth((p - 3.55) * 3) + ")";
    seal.querySelector("path")!.style.strokeDashoffset = String(
      1 - smooth((p - 3.77) * 5),
    );
    const distance = p < 1 ? 0 : p - Math.round(p);
    const fade = smooth((Math.abs(distance) - 0.21) / 0.19);
    copy.style.opacity = String(
      (1 - fade) * (cover ? smooth((p - 0.48) * 2) : 1),
    );
    copy.style.transform =
      "translate(-50%,-50%) translateY(" + -distance * height * 0.24 + "px)";
    copy.style.top =
      p <= 1.5
        ? flight
          ? (mobile ? 74 : 79) - (mobile ? 24 : 19) * unfold + "%"
          : 69 - 19 * unfold + "%"
        : mobile
          ? "68%"
          : flight && scene === 2
            ? "60%"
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

export function Sound({
  replay,
}: {
  replay: React.RefObject<null | (() => void)>;
}) {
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
  useImperativeHandle(replay, () => () => {
    void toggle(true);
  });
  async function toggle(restart = false) {
    const tracks = Array.from(button.current!.querySelectorAll("audio"));
    if (restart)
      tracks.forEach((t) => {
        t.currentTime = 0;
      });
    if (playing && !restart) {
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
      const resumed = mix.current.ctx.resume();
      balance();
      await Promise.all([resumed, ...tracks.map((t) => t.play())]);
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
      onClick={() => void toggle()}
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
