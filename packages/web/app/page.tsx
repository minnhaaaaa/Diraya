"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ArrowUp,
  Play,
  Pause,
  Plus,
  List,
  X,
} from "@phosphor-icons/react";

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

import { Journey, animate, Sound } from "./journey";
export default function Home() {
  const [scene, setScene] = useState(0);
  const [menu, setMenu] = useState(false);
  const [past, setPast] = useState(false);
  const [tour, setTour] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const area = stage.current!;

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
      setTour(false);
    }
    function key(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setMenu(false);
        menuButton.current?.focus();
      }
      if (
        [
          "Escape",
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
      window.removeEventListener("wheel", cancel);
      window.removeEventListener("touchmove", cancel);
      window.removeEventListener("keydown", key);
    };
  }, []);
  function jump(index: number) {
    window.scrollTo({
      top: (index === 0 ? 0 : index + 1) * stage.current!.offsetHeight,
    });
  }
  useEffect(() => {
    if (!tour) return;

    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();
    const from = window.scrollY / stage.current!.offsetHeight;
    let id = 0;
    function play(now: number) {
      const time = (now - start) / 1000;
      const position = Math.min(4, from + time / 7.5);
      const value = reduced ? Math.floor(position) : position;
      window.scrollTo({
        top: value * stage.current!.offsetHeight,
        behavior: "instant",
      });
      if (position >= 4) setTour(false);
      else id = requestAnimationFrame(play);
    }
    id = requestAnimationFrame(play);
    return () => cancelAnimationFrame(id);
  }, [tour]);

  const [label, first, second, description] = chapters[scene];
  const close = () => {
    setMenu(false);
    setTour(false);
  };
  return (
    <>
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
          {links.map(([text, url], i) => (
            <a
              key={url}
              onClick={close}
              href={url}
              aria-current={
                (past ? 2 : scene ? 1 : 0) === i ? "location" : undefined
              }
            >
              {text}
            </a>
          ))}
        </nav>
        <div className="flex items-center gap-4 lg:gap-8">
          <Sound />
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
            className="grid place-items-center size-11 md:hidden"
            aria-label="Menu"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            {menu ? <X /> : <List />}
          </button>
        </div>
      </header>
      <main>
        <section id="overview" aria-label="Product preview">
          <div id="story" />
          <div className="stage" ref={stage} data-scene={scene}>
            <Journey />
            <div className="copy">
              <div aria-live="polite" aria-atomic="true">
                <div className="reveal">
                  {scene > 0 && (
                    <div className="kicker">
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
            <div className="director">
              {scene === 3 && !tour ? (
                <a className="pill primary" href="#faq">
                  Explore FAQ <ArrowDown />
                </a>
              ) : (
                <button className="pill primary" onClick={() => setTour(!tour)}>
                  {tour ? <Pause weight="fill" /> : <Play weight="fill" />}
                  {tour
                    ? "Pause story"
                    : scene
                      ? "Continue story"
                      : "Play story"}
                </button>
              )}
            </div>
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
                <ArrowDown /> {scene === 3 ? "FAQ" : "Scroll to explore"}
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
        <a href="#overview" className="flex items-center gap-3 min-h-11">
          Back to top <ArrowUp />
        </a>
      </footer>
    </>
  );
}
