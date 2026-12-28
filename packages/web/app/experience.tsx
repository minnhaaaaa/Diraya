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

import { Tender, tenderSteps } from "./tender";
import { Project } from "./project";

const galleryChapters = [
  [
    "Overview",
    "What is",
    "Diraya?",
    "Diraya is your team’s AI agent. Ask one question in your work chat. It searches the emails, chats and files you can access, shows its sources and helps you act.",
  ],
  [
    "ADNOC / Hypothetical tender",
    "150 pages.",
    "Due tomorrow.",
    "Imagine you’re bidding to maintain five ADNOC facilities. You worked on a similar bid last month. Do you spend the evening digging through emails and team chats to find it?",
  ],
  [
    "Company Brain",
    "Which version",
    "did we send?",
    "Ask Diraya in your work chat. It finds a draft in the team thread, then follows the submission email to the final Ruwais proposal. You can open both sources.",
  ],
  [
    "Company Brain / Comparing bids",
    "What’s",
    "changed?",
    "The old proposal gave your team 30 days to start work. Page 38 of the new tender says 21. Diraya flags the difference before anyone copies the old plan.",
  ],
];

const chapters = [
  [
    "Overview",
    "One AI agent for",
    "your entire company.",
    "In the apps you already use. In English and Arabic.",
  ],
  [
    "Company Brain",
    "Find the",
    "source.",
    "Imagine asking in your work chat for a reply based on the latest policy. Diraya checks which documents you can access and points you to the exact page and version.",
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
    "With your approval, Diraya saves the revised draft in your email app and reads it back to check the wording. You open the draft and decide when to send it.",
  ],
];

const questions = [
  [
    "Can my team use Diraya today?",
    "Diraya is in development for UAE organisations. Once your administrator connects the software you already use, employees will be able to work with Diraya without installing another app.",
  ],
  [
    "Which languages will Diraya support?",
    "You’ll be able to start a request in English, Arabic or a mix of both and continue the same assignment with a colleague in either language.",
  ],
  [
    "Who decides what Diraya can read?",
    "Your administrator selects each source separately. These can include your organisation’s document libraries, email and chat. Each person’s existing permissions still apply. Connected PDFs provide page and version references.",
  ],
  [
    "What happens when someone joins?",
    "You and your colleague can ask the same agent questions, add context and correct the draft in one shared chat. Private messages stay private, and Diraya checks document access for everyone in the conversation.",
  ],
  [
    "How does the Company Brain stay current?",
    "Diraya follows changes to authorised PDFs in connected libraries. It links people, projects and decisions, checks the current revision and cites the page. If sources disagree, it flags the conflict for review. Private conversations never become shared company knowledge.",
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
  ["Multiplayer AI", "#tender"],
  ["Time savings", "#savings"],
  ["Company Brain", "#handoff"],
  ["Urgent calls", "#calls"],
  ["Videos", "#videos"],
  links[2],
];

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
      // Hold each chapter long enough to read, then follow the same scroll path as manual navigation.
      const time = Math.max(0, (now - start - 2200) / 1000);
      const first = Math.min(1, Math.max(0, (time - 1.8) / 4.2));
      let position = Math.min(
        4,
        first * first * (3 - 2 * first) + Math.max(0, time - 6) / 7.5,
      );

      if (!folio && time >= 6) {
        position = 1;
        for (const start of [13, 23, 33, 43, 51, 60, 70, 81, 91]) {
          const t = Math.max(0, Math.min(1, (time - start) / 1.6));
          position += t * t * (3 - 2 * t);
        }
      }
      window.scrollTo({
        top: position * stage.current!.offsetHeight,
        behavior: "instant",
      });
      if (position >= (folio ? 4 : 5 + tenderSteps)) setPhase("manual");
      else tourFrame.current = requestAnimationFrame(play);
    }
    tourFrame.current = requestAnimationFrame(play);
    return () => {
      cancelAnimationFrame(tourFrame.current);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [phase, folio]);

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
            {!folio && <canvas className="weave" aria-hidden />}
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
                      {folio && "Product preview / "}
                      {label}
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
                <a className="pill primary" href={folio ? "#faq" : "#tender"}>
                  {folio ? "Explore FAQ" : "Build the proposal"} <ArrowDown />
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
                    : "Continue"
                  : "Scroll to explore"}
              </button>
              <div className="flex items-center gap-3">
                <span className="counter flex items-center gap-3 mr-3">
                  {folio && <>0{scene + 1}</>}
                  <span className="line">
                    <i style={{ transform: "scaleX(var(--travel))" }} />
                  </span>
                  {folio && "04"}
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
                    if (!folio && scene === 3)
                      document.getElementById("tender")?.scrollIntoView();
                    else jump((scene + 1) % 4);
                  }}
                >
                  <ArrowRight />
                </button>
              </div>
            </div>
          </div>
        </section>
        {!folio && <Tender stop={close} />}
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
                id={i === questions.length - 1 ? "enterprise" : undefined}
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
