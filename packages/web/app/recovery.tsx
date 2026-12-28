import { SandOrb } from "./sand-orb";
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowRight } from "@phosphor-icons/react";

const scenes = [
  [
    "Multiplayer AI",
    "Three teams. One agent.",
    "Invite your colleagues into the same chat. Diraya builds one shared briefing.",
    "See Sara’s update",
  ],
  [
    "Tomorrow’s meeting",
    "The credit came through.",
    "Sara confirms it in the chat. Diraya updates everyone’s briefing.",
    "See time saved",
  ],
  [
    "Estimated staff time saved",
    "3h 15m saved",
    "4 hours manually · 45 minutes with Diraya",
    "See monthly impact",
  ],
];
export const recoverySteps = scenes.length;
const team = [
  ["Ahmed", "Engineering", "Service restored", "Repair report attached"],
  ["Sara", "Billing", "Credit still pending", "Credit on revised bill"],
  ["Omar", "Accounts", "Waiting for Billing", "Briefing ready to review"],
];

function SharedPlan({ updated }: { updated: boolean }) {
  return (
    <div className="shared-plan">
      {team.map(([person, role, first, next]) => (
        <div className="case-person" key={person}>
          <div>
            <b>{person}</b>
            <small>{role}</small>
          </div>
          <strong key={String(updated)}>{updated ? next : first}</strong>
        </div>
      ))}
    </div>
  );
}

export function Recovery({ stop }: { stop: () => void }) {
  const root = useRef<HTMLElement>(null);
  const [step, setStep] = useState(0);
  useEffect(() => {
    const section = root.current!;
    const frame = section.firstElementChild as HTMLElement;
    let pending = 0;
    const sync = () => {
      pending = 0;
      const progress =
        -section.getBoundingClientRect().top / frame.offsetHeight;
      const current = Math.max(
        0,
        Math.min(recoverySteps - 1, Math.round(progress)),
      );
      const still =
        !!section.closest(".motion-reduced") ||
        (matchMedia("(prefers-reduced-motion: reduce)").matches &&
          !section.closest(".motion-enabled"));
      frame.toggleAttribute("data-motion", !still);
      const pos = still ? current : Math.max(0, Math.min(2, progress));
      const offset = pos - current;
      const opacity = Math.min(1, Math.max(0, (0.5 - Math.abs(offset)) * 3.6));
      frame.style.setProperty("--fade", String(opacity));
      // Keep the three contributors in place while their shared plan changes.
      frame.style.setProperty(
        "--team-exit",
        String(Math.max(0, Math.min(1, (pos - 1.15) / 0.35))),
      );
      frame.style.setProperty("--offset", String(offset));
      section.toggleAttribute("data-blue", progress >= -0.01 && progress < 1.5);
      setStep(current);
    };
    const schedule = () => {
      if (!pending) pending = requestAnimationFrame(sync);
    };
    sync();

    window.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(pending);

      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, []);
  const [label, title, description, action] = scenes[step];
  function move(delta: number) {
    stop();
    const el = root.current!;
    window.scrollTo({
      top:
        window.scrollY +
        el.getBoundingClientRect().top +
        (step + delta) * el.firstElementChild!.clientHeight,
    });
  }
  return (
    <section
      id="recovery"
      aria-label="Client recovery example"
      ref={root}
      style={{ "--steps": recoverySteps } as React.CSSProperties}
    >
      <div className="recovery-stage" data-case={step}>
        {step === 2 && <SandOrb />}
        <div className="recovery-copy" aria-live="polite">
          <small>{label}</small>
          <h2>{title}</h2>
          <p>{description}</p>
        </div>
        {step < 2 && <SharedPlan updated={step === 1} />}
        <div className="recovery-nav">
          <button onClick={() => move(1)}>
            <ArrowDown />
            {action}
          </button>
          <div>
            <button
              className="circle"
              aria-label="Previous recovery scene"
              onClick={() => move(-1)}
            >
              <ArrowLeft />
            </button>
            <button
              className="circle"
              aria-label="Next recovery scene"
              onClick={() => move(1)}
            >
              <ArrowRight />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
