import { useEffect, useState } from "react";
import {
  Bell,
  CalendarBlank,
  ChatCircleDots,
  Cursor,
  FileText,
  EnvelopeSimple,
  PaperPlaneRight,
  Phone,
  UserPlus,
  ArrowCounterClockwise,
} from "@phosphor-icons/react";

const question =
  "Can the fibre shipment from Dubai enter our Abu Dhabi site today?";
const sources = [
  [
    "Site policy",
    "Site access · p. 8",
    "Deliveries close at 5 pm unless the site manager approves late entry in writing.",
  ],
  [
    "Your email",
    "Supplier → You",
    "The truck left Jebel Ali with the fibre reels. ETA at the Mussafah site is 5:20 pm.",
  ],
  [
    "Noor’s email",
    "Site manager → Noor",
    "Late entry approved for today’s fibre shipment until 5:30 pm.",
  ],
];

function Agent() {
  return (
    <span className="agent-face">
      <img src="/diraya.svg" width="24" height="24" alt="" />
    </span>
  );
}

function Thread({
  scene,
  pause,
  invite,
}: {
  scene: number;
  pause: () => void;
  invite: () => void;
}) {
  const [step, setStep] = useState(0);
  const [typed, setTyped] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const source = selected ?? (step >= 2 ? Math.min(step - 2, 2) : -1);
  useEffect(() => {
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const timers: number[] = [];
    function start() {
      timers.forEach(clearTimeout);
      if (motion.matches) {
        setStep(4);
        setTyped(question.length);
        return;
      }
      if (scene === 1) {
        for (let i = 1; i <= question.length; i++)
          timers.push(window.setTimeout(() => setTyped(i), 650 + i * 33));
      }
      const times =
        scene === 1
          ? [3000, 3650, 4450]
          : scene === 2
            ? [1800, 2900, 4150, 5500]
            : [700, 1550, 4050, 6550];
      times.forEach((ms, i) =>
        timers.push(
          window.setTimeout(() => setStep((prev) => Math.max(prev, i + 1)), ms),
        ),
      );
    }
    start();
    motion.addEventListener("change", start);
    return () => {
      timers.forEach(clearTimeout);
      motion.removeEventListener("change", start);
    };
  }, [scene]);
  const [repeat, setRepeat] = useState(false);
  const joined = scene === 3 || (scene === 2 && step > 0 && !repeat);
  const choosing = scene === 2 && !joined;

  return (
    <div className="thread">
      <div className="thread-head">
        <Agent />
        <b>Diraya</b>
        {!joined ? (
          <button
            className="invite-person"
            onClick={() => {
              pause();
              if (scene === 1) invite();
              else {
                setRepeat(false);
                setStep(4);
              }
            }}
          >
            <UserPlus /> Invite colleague
            {choosing && !repeat && (
              <Cursor className="demo-pointer" aria-hidden weight="fill" />
            )}
          </button>
        ) : (
          <span className="members">You · Noor · Diraya</span>
        )}
      </div>
      <div className="messages" aria-live="polite">
        {scene === 1 && (
          <>
            {step > 0 && <div className="mine">{question}</div>}
            {step === 2 && (
              <div className="thinking">
                Checking your email and site policy…
              </div>
            )}
            {step >= 3 && (
              <div className="reply">
                <b>Diraya</b>
                <p>
                  The truck is due at Mussafah at 5:20 pm. That’s 20 minutes
                  after closing. Has the site manager approved late entry?
                </p>
                <div className="citation">
                  Supplier email · Site access policy, p. 8
                </div>
              </div>
            )}
          </>
        )}
        {scene === 2 && (
          <>
            {!joined ? (
              <div className="reply">
                <b>Diraya</b>
                <p>
                  Noor coordinates site access in Abu Dhabi. Invite her to check
                  the exception together.
                </p>
              </div>
            ) : (
              <>
                <div className="joined">Noor joined · Fibre delivery</div>
                {step >= 2 && (
                  <div className="mine">
                    I’ve shared the supplier’s ETA. Can we get in at 5:20?
                  </div>
                )}
                {step >= 3 && (
                  <div className="reply">
                    <b>Noor · Site operations</b>
                    <p>
                      Yes. I’ve shared the site manager’s approval until 5:30.
                    </p>
                  </div>
                )}
                {step >= 4 && (
                  <div className="citation">
                    Only the two approved email excerpts were shared.
                  </div>
                )}
              </>
            )}
          </>
        )}
        {scene === 3 && (
          <>
            <div className="reply">
              <b>Diraya</b>
              {step === 0 ? (
                <p>Checking the delivery window…</p>
              ) : (
                <p>
                  Yes. The site manager approved entry until <b>5:30 pm</b>. At
                  5:20, your driver has <b>10 minutes to spare.</b>
                </p>
              )}
            </div>
            {step >= 2 && (
              <div className="source-row">
                {sources.map(([name], i) => (
                  <button
                    key={name}
                    aria-pressed={source === i}
                    onClick={() => {
                      pause();
                      setSelected(i);
                    }}
                  >
                    {i === 0 ? <FileText /> : <EnvelopeSimple />}
                    {name}
                  </button>
                ))}
              </div>
            )}
            {source >= 0 && (
              <div key={source} className="excerpt">
                <b>{sources[source][1]}</b>
                <p>{sources[source][2]}</p>
              </div>
            )}
          </>
        )}
      </div>
      {scene === 2 && joined ? (
        <button
          className="repeat-invite"
          onClick={() => {
            pause();
            setRepeat(true);
            setStep(0);
          }}
        >
          <ArrowCounterClockwise /> Try the invitation
        </button>
      ) : scene === 3 ? (
        <div className="demo-note">
          {source < 0
            ? "Select a source to read the excerpt"
            : "Shared with you and Noor"}
        </div>
      ) : (
        <div className="composer" aria-hidden>
          {step === 0 && scene === 1 ? (
            <span className="typing">{question.slice(0, typed)}</span>
          ) : (
            "Type a message"
          )}
          <PaperPlaneRight />
        </div>
      )}
    </div>
  );
}

export function TeamsDemo({
  scene,
  pause,
  invite,
}: {
  scene: number;
  pause: () => void;
  invite: () => void;
}) {
  return (
    <section className="teams-demo" aria-label="Microsoft Teams simulation">
      <div className="teams-bar">
        <ChatCircleDots weight="fill" /> Microsoft Teams <span>Simulation</span>
      </div>
      <div className="teams-body">
        <div className="teams-rail" aria-hidden>
          <Bell />
          <ChatCircleDots weight="fill" />
          <CalendarBlank />
          <Phone />
        </div>
        {scene > 0 && (
          <Thread key={scene} scene={scene} pause={pause} invite={invite} />
        )}
      </div>
    </section>
  );
}
