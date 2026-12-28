import { useEffect, useRef, useState } from "react";
import {
  Play,
  Pause,
  ArrowCounterClockwise,
  CornersOut,
  X,
} from "@phosphor-icons/react";

import chapters from "../walkthrough/story.json";

type Props = { scene: number; advance: () => void };

function Clip({ scene, advance }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [progress, setProgress] = useState(0);
  const chapter = chapters[scene - 1];
  const path = "/diraya-chat-" + scene;
  useEffect(() => {
    const player = video.current!;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    if (!reduced.matches) void player.play().catch(() => {});
    function stop() {
      player.pause();
    }
    reduced.addEventListener("change", stop);
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) stop();
    });
    observer.observe(player);
    return () => {
      observer.disconnect();
      reduced.removeEventListener("change", stop);
      stop();
    };
  }, []);
  function toggle() {
    const player = video.current!;
    if (player.paused) void player.play().catch(() => setFailed(true));
    else player.pause();
  }
  return (
    <>
      <div className="film-caption">
        <span>Prototype · Client recovery example</span>
      </div>
      <video
        ref={video}
        aria-label={chapter.title + " · prototype recording"}
        muted
        playsInline
        preload="metadata"
        poster={path + ".webp"}
        onPlay={() => {
          setPlaying(true);
          setEnded(false);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setEnded(true);
          advance();
        }}
        onTimeUpdate={(e) =>
          setProgress(
            e.currentTarget.currentTime / e.currentTarget.duration || 0,
          )
        }
        onError={() => setFailed(true)}
        onClick={toggle}
      >
        <source src={path + ".mp4"} type='video/mp4; codecs="avc1.64001f"' />
        <source src={path + ".webm"} type="video/webm" />
      </video>
      <div className="film-tools">
        {!failed && (
          <button
            aria-label={
              playing ? "Pause clip" : ended ? "Replay clip" : "Play clip"
            }
            onClick={toggle}
          >
            {playing ? (
              <Pause weight="fill" />
            ) : ended ? (
              <ArrowCounterClockwise />
            ) : (
              <Play weight="fill" />
            )}
          </button>
        )}
        <div className="film-track" aria-hidden>
          <i style={{ transform: "scaleX(" + progress + ")" }} />
        </div>
        <button
          onClick={() => {
            video.current?.pause();
            dialog.current?.showModal();
          }}
        >
          Transcript
        </button>
        <button
          aria-label="Expand video"
          onClick={() => {
            const player = video.current!;
            if (player.requestFullscreen)
              void player
                .requestFullscreen()
                .catch(() => dialog.current?.showModal());
            else if ("webkitEnterFullscreen" in player)
              (
                player as HTMLVideoElement & {
                  webkitEnterFullscreen: () => void;
                }
              ).webkitEnterFullscreen();
            else dialog.current?.showModal();
          }}
        >
          <CornersOut />
        </button>
      </div>
      <dialog ref={dialog} aria-label={chapter.title}>
        <form method="dialog">
          <b>{chapter.title}</b>
          <button aria-label="Close transcript">
            <X />
          </button>
        </form>
        {chapter.lines.map(([name, line]) => (
          <p key={line}>
            <strong>{name}</strong>
            {line}
          </p>
        ))}
      </dialog>
    </>
  );
}

export function TeamsDemo() {
  const ref = useRef<HTMLDialogElement>(null);
  const [scene, setScene] = useState(0);
  return (
    <>
      <button
        onClick={() => {
          setScene(1);
          ref.current?.showModal();
        }}
      >
        Watch demo ↗
      </button>
      <dialog
        className="teams-demo"
        ref={ref}
        onClose={() => setScene(0)}
        aria-label="Client recovery prototype walkthrough"
      >
        <div className="film-tools">
          {chapters.map(({ title }, i) => (
            <button
              key={title}
              aria-pressed={scene === i + 1}
              onClick={() => setScene(i + 1)}
            >
              {title}
            </button>
          ))}
          <button aria-label="Close demo" onClick={() => ref.current?.close()}>
            <X />
          </button>
        </div>
        {scene > 0 && (
          <Clip
            key={scene}
            scene={scene}
            advance={() => {
              if (scene < 3) setScene(scene + 1);
            }}
          />
        )}
      </dialog>
    </>
  );
}
