import { ArrowDown } from "@phosphor-icons/react";

export function Cover({ advance }: { advance: () => void }) {
  return (
    <div className="cover">
      <button className="read-on" onClick={advance}>
        <ArrowDown />{" "}
        <span>
          Scroll for
          <br />
          the story
        </span>
      </button>
      <p className="standfirst">
        How one AI agent brings your company’s knowledge and people together.
      </p>
      <svg
        className="masthead"
        viewBox="0 0 1000 86"
        preserveAspectRatio="none"
        aria-label="Diraya"
        role="img"
      >
        <text x="0" y="86" textLength="1000" lengthAdjust="spacingAndGlyphs">
          DIRAYA
        </text>
      </svg>
    </div>
  );
}
