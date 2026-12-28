import { useState, useEffect } from "react";

type CallProps = {
  active: boolean;
  audio: React.RefObject<HTMLAudioElement | null>;
  lines: [string, string, string];
};

export function IncomingCall({ active, audio, lines }: CallProps) {
  const [state, setState] = useState<"ready" | "ring" | "voice" | "done">(
    "ready",
  );
  const [line, setLine] = useState(-1);
  useEffect(() => {
    const player = audio.current!;
    function update() {
      const t = player.currentTime;
      const audible = !player.paused;
      setState(
        !active
          ? "ready"
          : player.ended
            ? "done"
            : !audible
              ? "ready"
              : t < 2.2
                ? "ring"
                : "voice",
      );
      setLine(
        !active || !audible || t < 2.2 ? -1 : t < 4.3 ? 0 : t < 7.15 ? 1 : 2,
      );
    }
    update();

    const events = ["playing", "pause", "ended", "timeupdate"];
    events.forEach((e) => player.addEventListener(e, update));
    return () => {
      events.forEach((e) => player.removeEventListener(e, update));
    };
  }, [active, audio]);

  return (
    <div className="incoming" data-call={state}>
      <div className="call-time">What if I miss an urgent email?</div>
      <h1>
        Diraya calls
        <br />
        your mobile.
      </h1>
      <p>
        “<span className={line === 0 ? "spoken" : ""}>{lines[0]}</span>{" "}
        <strong className={line === 1 ? "spoken" : ""}>{lines[1]}</strong>{" "}
        <span className={line === 2 ? "spoken" : ""}>{lines[2]}</span>”
      </p>
      <small>7:30 pm · Planned opt-in call</small>
    </div>
  );
}
