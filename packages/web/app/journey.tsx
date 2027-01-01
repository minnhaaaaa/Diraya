"use client";
import { useEffect, useRef, useImperativeHandle } from "react";

import { weave } from "./weave";
import { isLight, onTheme } from "./theme";
import { drawSand } from "./sand";
import { TitleFrame } from "./title-frame";
import { createFlight } from "./flight";
const clamp = (x: number) => Math.max(0, Math.min(1, x));
function smooth(x: number) {
  const t = clamp(x);
  return t * t * (3 - 2 * t);
}

function TransitionWords({ words }: { words: string[] }) {
  return (
    <div className="verbs" aria-hidden="true">
      {words.map((word) => (
        <svg key={word} viewBox="0 0 1000 71" preserveAspectRatio="none">
          <text x="0" y="70" textLength="1000" lengthAdjust="spacingAndGlyphs">
            {word}
          </text>
        </svg>
      ))}
    </div>
  );
}

// Each transition is centred halfway between two scenes, in either direction.
function scrubWords(
  verbs: NodeListOf<SVGSVGElement>,
  progress: number,
  gallery = true,
) {
  verbs.forEach((verb, i) => {
    const delta = progress - i - 0.5;
    const visibility =
      1 - smooth((Math.abs(delta) - 0.045) / (gallery ? 0.115 : 0.17));
    verb.style.opacity = String(visibility);
    verb.style.transform = `translateX(${delta * (i % 2 ? 95 : -95)}%) scaleY(${0.7 + 0.3 * visibility})`;
  });
}

function chapterOpacity(distance: number) {
  return 1 - smooth((Math.abs(distance) - 0.17) / 0.17);
}

export function Journey({ folio }: { folio: boolean }) {
  return (
    <div className="world" aria-hidden>
      {folio && (
        <>
          <div className="architecture" />
          <svg className="currents" aria-hidden>
            <path strokeWidth="1.65" />
            <path />
            <path strokeWidth="1.35" />
          </svg>
        </>
      )}
      {!folio && <TitleFrame />}
      <TransitionWords
        words={folio ? ["FIND", "SHARE", "VERIFY"] : ["CALL", "FIND", "TRACE"]}
      />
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
      {folio && (
        <>
          <div className="colleague" />
          <div className="colleague" />
        </>
      )}
      {folio && (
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
      )}
    </div>
  );
}

export function animate(
  stage: HTMLElement,
  changed: (scene: number, past: boolean, connected: boolean) => void,
) {
  const flight = createFlight(stage);
  const cover = stage.querySelector<HTMLElement>(".cover");
  const architecture = stage.querySelector<HTMLElement>(".architecture");
  const cinema = stage.querySelector<HTMLElement>(".cinema");
  const aperture = stage.querySelector<SVGGElement>(".title-frame g");
  const ink = stage.querySelector<SVGPathElement>(".ink");
  const sand = stage.querySelector<HTMLCanvasElement>(".sand");
  const art = stage.querySelector<HTMLCanvasElement>(".weave");
  const paint = art && weave(art);
  const verbs = stage.querySelectorAll<SVGSVGElement>(".verbs svg");

  const prints = stage.querySelectorAll<HTMLElement>(".print");
  const colleagues = stage.querySelectorAll<HTMLElement>(".colleague");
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

    if (sand) drawSand(sand, width, height);
    layDunes();
    flight?.resize(width, height);
    scroll();
  }
  // Cover the viewport with the same dunes as the stage behind the title.
  function layDunes() {
    const image = stage.querySelector<SVGImageElement>("#dunes image");
    const svg = aperture?.ownerSVGElement;
    if (!image || !svg || !isLight()) return;
    const box = svg.getBoundingClientRect(),
      view = stage.getBoundingClientRect();
    const unitX = box.width / 1000,
      unitY = box.height / 520;
    // The extra 3% covers the edges as the zoom starts.
    const scale = Math.max(width / 2000, height / 1250) * 1.03;
    const w = (2000 * scale) / unitX,
      h = (1250 * scale) / unitY;
    const x = (view.left + width / 2 - box.left) / unitX,
      y = (view.top + height / 2 - box.top) / unitY;
    // The pattern starts at -1200, -1200.
    image.setAttribute("width", String(w));
    image.setAttribute("height", String(h));
    image.setAttribute("x", String(1200 + x - w / 2));
    image.setAttribute("y", String(1200 + y - h / 2));
    image.setAttribute("href", "/dunes.webp");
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
    const still =
      !!stage.closest(".motion-reduced") ||
      (motion.matches && !stage.closest(".motion-enabled"));
    progress = still
      ? target
      : progress + (target - progress) * (1 - Math.exp(-dt / 72));
    if (Math.abs(progress - target) < 0.001) progress = target;
    const p = Math.min(4, still ? Math.round(progress) : progress);
    const scene = Math.max(0, Math.round(p) - 1);
    const connected =
      !!art && p >= 1.87 && p < 2.3 && target > 1.65 && target < 2.35;
    changed(scene, progress > 4.2, connected);
    copy.inert = !!art && p < 0.8;
    const time = still ? 0 : now * 0.001;
    const follow = 1 - Math.exp(-dt / 135);
    tilt = still ? 0 : tilt + (mouse - tilt) * follow;
    pitch = still ? 0 : pitch + (mouseY - pitch) * follow;
    const mobile = width < 768;
    const unfold = smooth(p);
    // Gallery scenes finish fading at .34. Reserve .35–.65 for type alone.
    // Use scroll position so rewinding follows exactly the same sequence.
    const distance = p < 1 ? 0 : p - Math.round(p);
    const sceneOpacity = chapterOpacity(distance);
    if (cinema && aperture && ink) {
      const zoom = smooth((p - 0.26) / 0.28);
      const scale = 1 + 7 * zoom ** 2;
      aperture.setAttribute(
        "transform",
        `translate(${478 + 22 * zoom} ${125 + 135 * zoom}) scale(${scale}) translate(-478 -125)`,
      );
      // Ease off the pigment on the photograph to retain architectural detail.
      if (sand)
        sand.style.opacity = String(
          0.66 - 0.47 * smooth(p / 0.3) + 0.24 * smooth((p - 0.8) / 0.2),
        );
      ink.style.opacity = String(1 - smooth(p / 0.27));
      cinema.style.opacity = String(1 - smooth((p - 0.79) / 0.21));
      stage.classList.toggle("title-visible", p < 0.76);
      if (art && paint) {
        const focus =
          scene === 1 ? 0 : sceneOpacity * smooth((p - 0.76) / 0.24);
        if (focus > 0) paint(smooth(p - 2), smooth(p - 3), time, tilt, pitch);
        art.style.opacity = String(focus);
        art.style.transform = `translate(-50%,-50%) translateY(${(1 - focus) * height * 0.18}px) scale(${0.88 + 0.12 * focus})`;
      }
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
    scrubWords(verbs, p - 1, !!art);
    const arrival = smooth((p - 1.64) / 0.36);
    const gather = smooth(p - 2),
      pair = smooth(p - 2),
      finish = smooth(p - 3);
    const places = mobile
      ? [
          [12, 20],
          [88, 18],
          [11, 78],
          [89, 79],
        ]
      : [
          [14, 32],
          [86, 29],
          [14, 73],
          [86, 65],
        ];
    prints.forEach((print, i) => {
      const [x, y] = places[i];
      const side = x < 50 ? -1 : 1;
      const depth = 1 + gather * 3.2;
      const tx =
        (x - 50) * width * 0.01 * depth * (1.75 - 0.75 * arrival) +
        tilt * (mobile ? 6 : Math.min(28, width * 0.018));
      const ty =
        (y - 50) * height * 0.01 * depth * (2.5 - 1.5 * arrival) +
        Math.sin(time * 0.85 + i) * 7 +
        pitch * (mobile ? 6 : 18);
      const scale = 0.45 + 0.55 * arrival + gather * 0.95;
      print.style.transform = `translate(-50%,-50%) translate3d(${tx}px,${ty}px,0) rotateY(${tilt * 8 + side * gather * 35}deg) scale(${scale})`;
      print.style.opacity = String(arrival * (scene === 1 ? sceneOpacity : 0));
    });
    colleagues.forEach((portrait, i) => {
      const side = i === 0 ? -1 : 1;
      const distance = 1 - pair + finish;
      const x =
        side * width * ((mobile ? 0.23 : 0.35) + distance * 0.58) + tilt * 14;
      const y = (mobile ? -height * 0.23 : 0) + Math.sin(time * 0.8 + i) * 6;
      portrait.style.opacity = String(1 - distance);
      portrait.style.transform = `translate(-50%,-50%) translate(${x}px,${y}px) rotate(${side * distance * 12}deg) scale(${1 - distance * 0.28})`;
    });
    if (flight) {
      const {
        fan,
        finish: foldIntoEnvelope,
        bank,
      } = flight.draw(p, time, tilt, pitch);
      leaves.forEach((leaf, i) => {
        const turn =
          (i - 4) * (fan * 9 + foldIntoEnvelope * 0.36) +
          bank * 5 * Math.sin(i * 0.65 + time * 2) +
          fan * 5 * Math.sin(time * 1.3 + i * 0.45);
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
    }
    const fade = smooth((Math.abs(distance) - 0.21) / 0.19);
    copy.style.opacity = String(
      (art ? sceneOpacity : 1 - fade) *
        (cover ? smooth((p - 0.48) * 2) : smooth((p - 0.76) / 0.18)),
    );
    copy.style.transform =
      "translate(-50%,-50%) translateY(" + -distance * height * 0.24 + "px)";
    copy.style.top = (art ? scene === 1 : p <= 1.5)
      ? cover
        ? (mobile ? 74 : 79) - (mobile ? 24 : 19) * unfold + "%"
        : 40 + 10 * unfold + "%"
      : mobile
        ? art
          ? "70%"
          : "68%"
        : flight && scene === 2
          ? "60%"
          : "49%";
    copy.style.left =
      !mobile && (art ? scene !== 1 : scene === 1 || scene === 3)
        ? "26%"
        : "50%";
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
  const stopTheme = onTheme(() => {
    layDunes();
    scroll();
  });
  document.addEventListener("visibilitychange", scroll);
  return () => {
    cancelAnimationFrame(frame);
    window.removeEventListener("scroll", scroll);
    window.removeEventListener("resize", resize);
    window.removeEventListener("pointermove", point);
    motion.removeEventListener("change", scroll);
    stopTheme();
    document.removeEventListener("visibilitychange", scroll);
  };
}

export function Sound({
  replay,
  alert,
  active,
}: {
  alert: React.RefObject<HTMLAudioElement | null>;
  active: boolean;
  replay: React.RefObject<null | (() => void)>;
}) {
  const rack = useRef<HTMLDivElement>(null);
  const restart = useRef(() => {});
  useImperativeHandle(replay, () => () => restart.current(), []);

  useEffect(() => {
    const tracks = Array.from(rack.current!.querySelectorAll("audio"));
    const clip = alert.current;
    const stage = document.querySelector<HTMLElement>(".stage")!;
    const end = document.getElementById(clip ? "videos" : "faq")!;
    let context: AudioContext | undefined;
    let gains: GainNode[] = [];
    const savings = clip && document.getElementById("savings");
    let finished = false;
    let atResult = false;
    function mix() {
      const remaining =
        end.getBoundingClientRect().top - (clip ? innerHeight * 0.92 : 0);
      if (
        remaining <= 2 ||
        window.innerHeight + scrollY >=
          document.documentElement.scrollHeight - 2
      ) {
        finished = true;
        tracks.forEach((t) => t.pause());
        clip?.pause();
        return;
      }
      if (!context || finished) return;
      const position = scrollY / stage.offsetHeight;
      // Cue the brightest loop with the savings reveal, independent of reading speed.
      const result = savings
        ? smooth(
            (1.5 - savings.getBoundingClientRect().top / stage.offsetHeight) /
              0.48,
          )
        : 0;
      if (result > 0 && !atResult) tracks[3].currentTime = 0;
      atResult = result > 0;
      const travel = clip
        ? smooth(position - 1) + smooth((position - 3) / 2.8) + result
        : position - 1;
      const level =
        (clip && !clip.paused ? 0.075 : 0.54) *
        (clip ? 1 + 0.15 * result : 1 - 0.75 * smooth(position - 4)) *
        smooth(remaining / (stage.offsetHeight * (clip ? 0.38 : 0.75)));
      gains.forEach(({ gain }, i) =>
        gain.setTargetAtTime(
          level * Math.sqrt(1 - smooth(Math.abs(i - travel))),
          context!.currentTime,
          0.12,
        ),
      );
    }
    function start() {
      if (document.hidden || finished) return;
      if (!context) {
        context = new AudioContext();
        gains = tracks.map((track) => {
          const gain = context!.createGain();
          gain.gain.value = 0;
          context!
            .createMediaElementSource(track)
            .connect(gain)
            .connect(context!.destination);
          return gain;
        });
      }
      mix();
      if (finished) return;
      if (context.state === "suspended") void context.resume().catch(() => {});
      tracks.forEach((t) => {
        if (t.paused) void t.play().catch(() => {});
      });
    }
    restart.current = () => {
      finished = false;
      tracks.forEach((t) => {
        t.currentTime = 0;
      });
      start();
    };
    function visibility() {
      if (document.hidden) tracks.forEach((t) => t.pause());
      else start();
    }
    const controller = new AbortController();
    const { signal } = controller;
    // Autoplay can be denied on a fresh visit. Retry within normal user activation.
    for (const event of ["click", "keydown", "touchend", "pointerdown"])
      window.addEventListener(event, start, { signal, capture: true });
    // Browser permission controls can return focus without a page click.
    window.addEventListener("focus", start, { signal });
    window.addEventListener("pageshow", start, { signal });
    window.addEventListener("scroll", mix, { signal });
    window.addEventListener("resize", mix, { signal });
    document.addEventListener("visibilitychange", visibility, { signal });
    clip?.addEventListener("playing", mix, { signal });
    clip?.addEventListener("pause", mix, { signal });
    const initial = requestAnimationFrame(start);
    return () => {
      cancelAnimationFrame(initial);
      controller.abort();
      tracks.forEach((t) => t.pause());
      void context?.close();
    };
  }, [alert]);
  useEffect(() => {
    const clip = alert.current;
    if (!clip || !active) return;
    const controller = new AbortController();
    const { signal } = controller;
    function speak() {
      if (!document.hidden && !clip!.ended && clip!.paused)
        void clip!.play().catch(() => {});
    }
    for (const event of ["click", "keydown", "touchend", "pointerdown"])
      window.addEventListener(event, speak, { signal, capture: true });
    // Browser permission controls can return focus without a page click.
    window.addEventListener("focus", speak, { signal });
    window.addEventListener("pageshow", speak, { signal });
    document.addEventListener(
      "visibilitychange",
      () => (document.hidden ? clip.pause() : speak()),
      { signal },
    );
    speak();
    return () => {
      controller.abort();
      clip.pause();
      clip.currentTime = 0;
    };
  }, [alert, active]);
  return (
    <div ref={rack} className="sound" hidden aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <audio key={i} preload="none" loop src={"/score-" + i + ".mp3"} />
      ))}
    </div>
  );
}
