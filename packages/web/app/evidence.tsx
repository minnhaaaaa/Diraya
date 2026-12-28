import { useState } from "react";
import { CaretDown, Quotes, ArrowsLeftRight } from "@phosphor-icons/react";

// Local illustration using the published preview FAQ. No mailbox access.
export function Evidence({
  question,
  answer,
  pause,
}: {
  question: string;
  answer: string;
  pause: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [compare, setCompare] = useState(false);
  const highlight = "English, Arabic or a mix of both";
  const [before, after] = answer.split(highlight);
  const draft =
    "You’ll be able to use English and Arabic in the same assignment.";
  const words = draft.split(/\s+/).length;
  return (
    <>
      <section className="evidence source-example" aria-label="Example source">
        <div className="example-head">
          <span>Diraya FAQ</span>
          <span>02 / 05</span>
        </div>
        <div className="passage">
          <Quotes weight="fill" aria-hidden />
          <h3>{question}</h3>
          <p>
            {before}
            {after !== undefined && <mark>{highlight}</mark>}
            {expanded ? after : after !== undefined ? "…" : null}
          </p>
        </div>
        <button
          aria-expanded={expanded}
          onClick={() => {
            pause();
            setExpanded(!expanded);
          }}
        >
          {expanded ? "Show excerpt" : "Read full answer"}{" "}
          <CaretDown aria-hidden />
        </button>
      </section>
      <section
        className="evidence draft-example"
        aria-label="Example draft comparison"
      >
        <div className="example-head">
          <span role="status">
            {compare ? `All ${words} words match` : "Reply draft"}
          </span>
          <span>Simulation</span>
        </div>
        <div className="passage" key={String(compare)}>
          <small>{compare ? "Approved wording" : "Subject"}</small>
          {compare ? <p>{draft}</p> : <h3>Re: Language support</h3>}
          <small>{compare ? "Read back from draft" : "Message"}</small>
          <p>
            <mark>{draft}</mark>
          </p>
        </div>
        <button
          aria-pressed={compare}
          onClick={() => {
            pause();
            setCompare(!compare);
          }}
        >
          {compare ? "Return to draft" : "Compare wording"}{" "}
          <ArrowsLeftRight aria-hidden />
        </button>
      </section>
    </>
  );
}
