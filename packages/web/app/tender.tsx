import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, X } from "@phosphor-icons/react";

const scenes = [
  [
    "ADNOC / Shared proposal",
    "What can",
    "we reuse?",
    "Diraya pulls the safety procedures and equipment lists from the Ruwais bid into a new draft. It leaves the start date open until Engineering confirms the team can be ready.",
    "Check the requirements",
  ],
  [
    "Company Brain / Requirements",
    "Who needs",
    "to weigh in?",
    "Diraya drafts answers to 31 of the 47 requirements. It groups the remaining 16 by team so each colleague knows exactly what to check.",
    "Invite the team",
  ],
  [
    "Multiplayer AI",
    "Three teams.",
    "One agent.",
    "Invite all three colleagues into the same chat with Diraya. Ahmed confirms 24 engineers can start in 21 days. Sara adds staff rates. Omar checks the terms. Diraya updates one shared proposal.",
    "Change the staffing plan",
  ],
  [
    "Multiplayer AI / Shared proposal",
    "Two engineers",
    "can’t make it.",
    "Ahmed tells Diraya, “We’ll need two contractors.” Diraya updates the plan for all three teams. Sara gets a new cost to check. Omar sees that hiring contractors needs written approval.",
    "See time saved",
  ],
  [
    "Estimated staff time saved",
    "About 24 hours.",
    "One tender.",
    "Suppose the same tender took 33 staff hours by hand and 8 hours 45 minutes with Diraya. Both estimates include three hours for your team’s final review.",
    "See monthly impact",
  ],
];
export const tenderSteps = scenes.length;
const team = [
  ["Ahmed", "Engineering", "24 staff engineers", "22 staff + 2 contractors"],
  ["Sara", "Finance", "Staff costs included", "Reprice two contractors"],
  ["Omar", "Legal", "21-day deadline checked", "Check written approval"],
];
const work = [
  ["Read requirements", "6 h", "1 h"],
  ["Find past proposals", "3 h", "15 min"],
  ["Write a first draft", "8 h", "2 h"],
  ["Coordinate teams", "5 h", "1 h"],
  ["Merge changes", "4 h", "30 min"],
  ["Check for gaps", "4 h", "1 h"],
  ["Final human review", "3 h", "3 h"],
];

function Estimate({ stop }: { stop: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button
        className="tender-math"
        onClick={() => {
          stop();
          dialog.current?.showModal();
        }}
      >
        How did we estimate this?
      </button>
      <dialog
        className="tender-table"
        aria-label="Estimated staff hours"
        ref={dialog}
      >
        <form method="dialog">
          <strong>Estimated staff hours</strong>
          <button aria-label="Close estimate">
            <X />
          </button>
        </form>
        <table>
          <thead>
            <tr>
              <th>One tender</th>
              <th>Manual</th>
              <th>Diraya</th>
            </tr>
          </thead>
          <tbody>
            {work.map(([task, before, after]) => (
              <tr key={task}>
                <th>{task}</th>
                <td>{before}</td>
                <td>{after}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th>Total</th>
              <td>33 h</td>
              <td>8 h 45 min</td>
            </tr>
          </tfoot>
        </table>
        <p>
          That’s 24 hours and 15 minutes across the team, rounded to 24 hours.
          These are example times for the same work. We haven’t measured
          customer savings.
        </p>
      </dialog>
    </>
  );
}

function Proposal({ step }: { step: number }) {
  const changed = step === 3;
  return (
    <div className="bid-art" aria-label="Example proposal">
      <div className="bid-stack">
        {Array.from({ length: 8 }, (_, i) => (
          <i
            aria-hidden
            key={i}
            style={{ "--sheet": i + 1 } as React.CSSProperties}
          />
        ))}
        <div className="bid-paper">
          <div className="bid-head">
            <img src="/diraya.svg" alt="Diraya" />
            <span>
              {step < 2
                ? "ADNOC bid"
                : step === 4
                  ? "Time comparison"
                  : "Shared draft"}
            </span>
          </div>
          {step === 0 && (
            <div className="bid-cover">
              <b>
                Facility
                <br />
                maintenance
              </b>
              <span>Draft proposal</span>
              <svg
                className="bid-print"
                aria-hidden
                viewBox="0 0 320 130"
                preserveAspectRatio="none"
              >
                {Array.from({ length: 32 }, (_, i) => (
                  <path
                    key={i}
                    pathLength="1"
                    d={`M0 ${64 + i * 2} C105 ${-60 + i * 4} 186 ${176 - i * 4} 320 ${12 + i * 3}`}
                  />
                ))}
              </svg>
              <div>5 sites　 /　Start date pending</div>
            </div>
          )}
          {step === 1 && (
            <div className="bid-scope">
              <b>47 requirements</b>
              <div className="bid-bars">
                <i />
              </div>
              {["Drafted", "Engineering", "Finance", "Legal"].map(
                (label, i) => (
                  <div key={label}>
                    <span>{label}</span>
                    <strong>{[31, 8, 5, 3][i]}</strong>
                  </div>
                ),
              )}
            </div>
          )}
          {(step === 2 || step === 3) && (
            <div className="bid-team">
              <b>Maintenance proposal</b>
              <div className="bid-people">
                {team.map(([name, role, plan, update], i) => (
                  <div
                    className="bid-person"
                    key={name}
                    style={{ "--order": i } as React.CSSProperties}
                  >
                    <span className="bid-dot" aria-hidden>
                      {name[0]}
                    </span>
                    <div>
                      <small>
                        {name} / {role}
                      </small>
                      <div className="bid-edit">
                        {changed && <span aria-hidden>{plan}</span>}
                        <strong>{changed ? update : plan}</strong>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              <span>
                {changed ? "Two checks pending" : "One shared conversation"}
              </span>
            </div>
          )}
          {step === 4 && (
            <div className="bid-hours">
              <b>Team hours</b>
              <span>Manual review and drafting</span>
              <strong>33 h</strong>
              <div className="bid-bars">
                <i />
              </div>
              <span>With Diraya</span>
              <strong>8 h 45 min</strong>
              <div className="bid-bars">
                <i />
              </div>
              <span>Illustrative estimate</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function Tender({ stop }: { stop: () => void }) {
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
        Math.min(tenderSteps - 1, Math.round(progress)),
      );
      setStep(current);
      frame.style.setProperty(
        "--turn",
        String(Math.min(1, Math.abs(progress - current) * 2)),
      );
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
  const [label, line, accent, description, action] = scenes[step];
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
      id="tender"
      aria-label="ADNOC tender example"
      ref={root}
      style={{ "--steps": tenderSteps } as React.CSSProperties}
    >
      <div className="tender-stage" data-bid={step}>
        <div className="tender-copy">
          <div key={step} aria-live="polite">
            <small>{label}</small>
            <h2>
              {line}
              <br />
              <span>{accent}</span>
            </h2>
            <p>{description}</p>
          </div>
          {step === 4 && <Estimate stop={stop} />}
        </div>
        <Proposal step={step} />
        <div className="tender-nav">
          <button onClick={() => move(1)}>
            <ArrowDown />
            {action}
          </button>
          <div>
            <button
              className="circle"
              aria-label="Previous tender scene"
              onClick={() => move(-1)}
            >
              <ArrowLeft />
            </button>
            <button
              className="circle"
              aria-label="Next tender scene"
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
