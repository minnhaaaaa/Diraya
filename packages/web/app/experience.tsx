"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ArrowUp,
  Plus,
  X,
} from "@phosphor-icons/react";

import { Project } from "./project";

const galleryChapters = [
  [
    "Overview",
    "One Company Brain.",
    "Multiplayer AI.",
    "Skip the folder hunt. Ask in Teams and let AI agents find the page your team needs.",
  ],
  [
    "Company Brain",
    "Find the",
    "source.",
    "Unsure where to start? Ask in Teams. The Company Brain finds the policy in PDFs you can access and cites the page and version.",
  ],
  [
    "Multiplayer",
    "Bring in",
    "a colleague.",
    "Invite a teammate to the same assignment. AI agents share the research and review the reply together. Private messages stay private.",
  ],
  [
    "Verification",
    "Check the",
    "result.",
    "After you approve a reply, Diraya checks the saved Outlook draft against your wording. You decide when to send it.",
  ],
];

const chapters = [
  [
    "Overview",
    "One AI agent for",
    "your entire company.",
    "Built for Microsoft Teams. In English and Arabic.",
  ],
  [
    "Company Brain",
    "Find the",
    "source.",
    "Imagine asking in Teams for a reply based on the latest policy. Diraya checks which documents you can access and points you to the exact page and version.",
  ],
  [
    "Multiplayer",
    "Bring in",
    "a colleague.",
    "A detail needs a second opinion. Invite a colleague to the assignment. They can share a correction while their private messages and mailbox stay private.",
  ],
  [
    "Verification",
    "Check the",
    "result.",
    "With your approval, Diraya saves the revised draft in Outlook and reads it back to check the wording. You open the draft and decide when to send it.",
  ],
];

const questions = [
  [
    "Can my team use Diraya today?",
    "Diraya is in development for UAE teams. This preview illustrates the intended experience. Hosted Microsoft Teams access and live company connections are still pending.",
  ],
  [
    "Which languages will Diraya support?",
    "You’ll be able to start a request in English, Arabic or a mix of both and continue the same assignment with a colleague in either language.",
  ],
  [
    "Who decides what Diraya can read?",
    "Your administrator selects each source separately. Planned sources include SharePoint, Teams, Outlook, Gmail and Slack. Each person’s existing permissions still apply. Connected PDFs provide page and version references.",
  ],
  [
    "What happens when someone joins?",
    "A colleague joins the assignment with their own access. They can see what has been shared with them and contribute a finding without opening up their inbox.",
  ],
  [
    "How will enterprise pricing work?",
    "The plan is one platform subscription per organisation. Your organisation chooses Claude, OpenAI, Grok or Gemini and pays that provider directly for API use.",
  ],
];

const links = [
  ["Overview", "#overview"],
  ["How it works", "#story"],
  ["FAQ", "#faq"],
];

const galleryLinks = [
  ...links.slice(0, 2),
  ["Time savings", "#savings"],
  ["Test results", "#results"],
  ["Urgent calls", "#calls"],
  ["Videos", "#videos"],
  links[2],
];

import { Evidence } from "./evidence";
import { Cover } from "./cover";
import { Journey, animate, Sound } from "./journey";
// The first stroke of public/diraya.svg, in the original logo coordinates.
function Opening({ finish }: { finish: () => void }) {
  return (
    <div
      className="opening"
      aria-hidden="true"
      onClick={finish}
      onAnimationEnd={(event) => {
        if (event.animationName === "open-stage") finish();
      }}
    >
      <div className="curtain">
        <div className="signature">
          <div className="mark">
            <svg className="dal" viewBox="0 0 260 260" fill="white">
              <path
                transform="translate(11 15)"
                d="M145 0C151 31 243 40 222 94C208 111 164 124 140 113C116 102 126 60 150 63Q162 64 170 77C149 64 133 78 135 85C141 97 184 89 214 72C191 49 128 43 145 0Z"
              />
            </svg>
            <img src="/diraya.svg" alt="" width={260} height={260} />
          </div>
          <span>Diraya</span>
        </div>
      </div>
    </div>
  );
}

export default function Experience({
  edition,
}: {
  edition: "gallery" | "folio";
}) {
  const folio = edition === "folio";
  const [paused, setPaused] = useState(true);
  const [scene, setScene] = useState(0);
  const [menu, setMenu] = useState(false);
  const [past, setPast] = useState(false);
  const [phase, setPhase] = useState<"opening" | "tour" | "manual">("opening");
  const replayAudio = useRef<null | (() => void)>(null);
  const [take, setTake] = useState(0);
  const tourFrame = useRef(0);
  const stage = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const area = stage.current!;

    if (!location.hash && !take)
      window.scrollTo({ top: 0, behavior: "instant" });
    let active = -1,
      previous = false;
    const cleanup = animate(area, (current, beyond) => {
      if (current !== active) {
        active = current;
        setScene(current);
      }
      if (previous !== beyond) {
        previous = beyond;
        setPast(beyond);
      }
    });
    function cancel() {
      cancelAnimationFrame(tourFrame.current);
      setPhase("manual");
    }
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    if (!take && (location.hash || (!folio && reduced.matches))) cancel();
    reduced.addEventListener("change", cancel);
    function key(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setMenu(false);
        menuButton.current?.focus();
      }
      if (
        [
          "Escape",
          " ",
          "Tab",
          "PageUp",
          "PageDown",
          "ArrowUp",
          "ArrowDown",
          "Home",
          "End",
        ].includes(e.key)
      )
        cancel();
    }
    window.addEventListener("wheel", cancel);
    window.addEventListener("touchmove", cancel);
    window.addEventListener("keydown", key);
    return () => {
      cleanup();
      reduced.removeEventListener("change", cancel);
      window.removeEventListener("wheel", cancel);
      window.removeEventListener("touchmove", cancel);
      window.removeEventListener("keydown", key);
    };
  }, [take, folio]);
  // Hold the first frame until the tab is actually visible and hydrated.
  useEffect(() => {
    if (phase !== "opening") return;
    let frame = 0;
    function sync() {
      cancelAnimationFrame(frame);
      if (document.hidden) {
        setPaused(true);
        return;
      }
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setPaused(false));
      });
    }
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [phase, folio, take]);
  function finishOpening() {
    const manual =
      !take && matchMedia("(prefers-reduced-motion: reduce)").matches;
    setPhase((state) =>
      state === "opening" ? (manual ? "manual" : "tour") : state,
    );
  }
  useEffect(() => {
    if (phase !== "opening" || paused) return;
    const timer = window.setTimeout(finishOpening, 5100);
    return () => window.clearTimeout(timer);
  }, [phase, paused, take]);
  function jump(index: number) {
    window.scrollTo({
      top: (index === 0 ? 0 : index + 1) * stage.current!.offsetHeight,
    });
  }
  useEffect(() => {
    if (phase !== "tour") return;

    let start = performance.now();
    let hiddenAt = 0;
    function visibility() {
      if (document.hidden) hiddenAt = performance.now();
      else if (hiddenAt) {
        start += performance.now() - hiddenAt;
        hiddenAt = 0;
      }
    }
    document.addEventListener("visibilitychange", visibility);
    function play(now: number) {
      // Both drafts use the same timeline for the four score crossfades.
      const time = Math.max(0, (now - start - 2200) / 1000);
      const first = Math.min(1, Math.max(0, (time - 1.8) / 4.2));
      const position = Math.min(
        4,
        first * first * (3 - 2 * first) + Math.max(0, time - 6) / 7.5,
      );

      window.scrollTo({
        top: position * stage.current!.offsetHeight,
        behavior: "instant",
      });
      if (position >= 4) setPhase("manual");
      else tourFrame.current = requestAnimationFrame(play);
    }
    tourFrame.current = requestAnimationFrame(play);
    return () => {
      cancelAnimationFrame(tourFrame.current);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [phase]);

  const [label, first, second, description] = (
    folio ? chapters : galleryChapters
  )[scene];
  const close = () => {
    setMenu(false);
    setPhase("manual");
  };
  return (
    <div
      className={
        edition +
        ((take && phase !== "manual") || (folio && phase === "opening")
          ? " motion-enabled"
          : "") +
        (phase === "opening" && paused ? " intro-paused" : "")
      }
    >
      {phase === "opening" && <Opening key={take} finish={finishOpening} />}
      <a
        href="#faq"
        className="sr-only focus:not-sr-only fixed top-0 z-50 bg-black"
      >
        Skip story
      </a>
      <header
        className={
          "fixed inset-x-0 top-0 z-30 flex items-center justify-between " +
          (past || menu ? "solid" : "")
        }
      >
        <a
          href="#overview"
          onClick={close}
          className="brand flex items-center gap-2"
        >
          <img src="/diraya.svg" width="48" height="48" alt="دراية" />
          Diraya
        </a>
        <nav className={menu ? "open" : ""}>
          {(folio ? links : galleryLinks).map(([text, url], i) => (
            <a
              key={url}
              onClick={close}
              href={url}
              aria-current={
                (past ? (folio ? 2 : -1) : scene ? 1 : 0) === i
                  ? "location"
                  : undefined
              }
            >
              {text}
            </a>
          ))}
          {!folio && (
            <a
              className="small-enterprise"
              href="#enterprise"
              onClick={() => {
                close();
                (
                  document.getElementById("enterprise") as HTMLDetailsElement
                ).open = true;
              }}
            >
              Enterprise
            </a>
          )}
          <>
            {folio && (
              <a
                href="#enterprise"
                onClick={() => {
                  close();
                  (
                    document.getElementById("enterprise") as HTMLDetailsElement
                  ).open = true;
                }}
              >
                Enterprise
              </a>
            )}
            <button
              className="replay"
              onClick={() => {
                window.scrollTo({ top: 0, behavior: "instant" });
                setMenu(false);
                setTake((n) => n + 1);
                setPhase("opening");
                replayAudio.current?.();
                menuButton.current?.focus({ preventScroll: true });
              }}
            >
              Replay with sound
            </button>
            {folio && (
              <a href="/">
                Draft 1 <ArrowUpRight />
              </a>
            )}
          </>
        </nav>
        <div className="flex items-center gap-4 lg:gap-8">
          <Sound replay={replayAudio} />
          <a
            className="pill enterprise"
            onClick={() => {
              close();
              (
                document.getElementById("enterprise") as HTMLDetailsElement
              ).open = true;
            }}
            href="#enterprise"
          >
            Enterprise <ArrowUpRight />
          </a>
          <button
            ref={menuButton}
            className={
              folio
                ? "index-toggle"
                : "menu-toggle grid place-items-center size-11"
            }
            aria-label="Menu"
            aria-expanded={menu}
            onClick={() => {
              setPhase("manual");
              setMenu(!menu);
            }}
          >
            {folio ? (
              menu ? (
                "[ Close ]"
              ) : (
                "[ Menu ]"
              )
            ) : menu ? (
              <X />
            ) : (
              <svg viewBox="0 0 28 16" width="28" aria-hidden>
                <path
                  stroke="currentColor"
                  strokeWidth="2"
                  d="M0 3H28M0 13H28"
                />
              </svg>
            )}
          </button>
        </div>
      </header>
      <main>
        <section id="overview" aria-label="Product preview">
          <div id="story" />
          <div className="stage" ref={stage} data-scene={scene}>
            <Journey folio={folio} />
            {!folio && <canvas className="sand" aria-hidden="true" />}
            {!folio && (
              <Evidence
                question={questions[1][0]}
                answer={questions[1][1]}
                pause={close}
              />
            )}
            {folio && (
              <Cover
                key={take}
                advance={() => {
                  close();
                  window.scrollTo({ top: stage.current!.offsetHeight });
                }}
              />
            )}

            <div className="copy">
              <div aria-live="polite" aria-atomic="true">
                <div className="reveal">
                  {scene > 0 && (
                    <div className="kicker">
                      {!folio && (
                        <span aria-hidden="true" className="chapter-number">
                          0{scene + 1}
                        </span>
                      )}
                      Product preview &nbsp; / &nbsp; {label}
                    </div>
                  )}
                  <h1>
                    {first}
                    <br />
                    <span>{second}</span>
                  </h1>
                  <p>{description}</p>
                </div>
              </div>
            </div>
            {scene === 3 && phase === "manual" && (
              <div className="director">
                <a className="pill primary" href={folio ? "#faq" : "#savings"}>
                  {folio ? "Explore FAQ" : "See time savings"} <ArrowDown />
                </a>
              </div>
            )}
            <div className="controls absolute flex items-center justify-between">
              <button
                className="flex gap-3 items-center min-h-11"
                onClick={() => {
                  close();
                  if (window.scrollY < stage.current!.offsetHeight * 0.5)
                    window.scrollTo({ top: stage.current!.offsetHeight });
                  else jump(scene + 1);
                }}
              >
                <ArrowDown />{" "}
                {scene === 3
                  ? folio
                    ? "FAQ"
                    : "Time savings"
                  : "Scroll to explore"}
              </button>
              <div className="flex items-center gap-3">
                <span className="counter flex items-center gap-3 mr-3">
                  0{scene + 1}
                  <span className="line">
                    <i style={{ transform: "scaleX(var(--travel))" }} />
                  </span>
                  04
                </span>
                <button
                  className="circle"
                  aria-label="Previous chapter"
                  onClick={() => {
                    close();
                    jump((scene + 3) % 4);
                  }}
                >
                  <ArrowLeft />
                </button>
                <button
                  className="circle"
                  aria-label="Next chapter"
                  onClick={() => {
                    close();
                    jump((scene + 1) % 4);
                  }}
                >
                  <ArrowRight />
                </button>
              </div>
            </div>
          </div>
        </section>
        {!folio && <Project />}
        <section id="faq" className="grid md:grid-cols-[2fr_3fr] gap-12">
          <h2>
            FAQ<span>.</span>
          </h2>
          <div>
            {questions.map(([q, a], i) => (
              <details
                key={q}
                name="questions"
                id={i === 4 ? "enterprise" : undefined}
              >
                <summary className="flex justify-between items-center gap-6">
                  {q}
                  <Plus />
                </summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
        </section>
      </main>
      <footer className="flex items-center justify-between">
        <span>Diraya &nbsp; / &nbsp; دراية</span>
        {!folio && (
          <small className="credit">
            <a href="https://commons.wikimedia.org/wiki/File:Dubai_Skyline_reflection.jpg">
              Dubai Skyline reflection
            </a>{" "}
            by Tvisha2 · cropped for display ·{" "}
            <a href="https://creativecommons.org/licenses/by-sa/4.0/">
              CC BY-SA 4.0
            </a>
          </small>
        )}
        <a href="#overview" className="flex items-center gap-3 min-h-11">
          Back to top <ArrowUp />
        </a>
      </footer>
    </div>
  );
}
