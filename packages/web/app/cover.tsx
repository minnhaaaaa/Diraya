import { ArrowDown } from "@phosphor-icons/react";

export function Flight() {
  return (
    <svg
      className="airspace"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <defs>
        <pattern
          id="hatch"
          width="5"
          height="6"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(31)"
        >
          <path d="M1 0V6M3 1v4" strokeWidth=".95" />
        </pattern>
      </defs>
      <path className="wake" stroke="#aa9aff" opacity=".9" strokeWidth="1.6" />
      <g className="landing">
        <circle r="4" fill="#b2a6ff" stroke="none" />
        <circle r="11" stroke="#b2a6ff" />
      </g>
      <g className="aircraft">
        <g className="flying-pages" opacity="0" strokeWidth="3">
          {[-3, -2, -1, 0, 1, 2, 3].map((leaf) => (
            <g key={leaf}>
              <path d="M-54 0H54V164H-54Z" fill="#faf8ef" stroke="#7769e9" />
              <path d="M-36 65H36M-36 82H24M-36 99H36" stroke="#777586" />
              <path d="M-36 121H32" stroke="#8f83ff" strokeWidth="12" />
            </g>
          ))}
        </g>
        <g className="plane">
          <path
            fill="var(--wing,transparent)"
            strokeWidth="2.6"
            d="M487 179L386 134Q494 109 700 35L567 275Q535 228 506 210L461 237Z"
          />
          <path
            strokeWidth="2.2"
            d="M462 238L503 192L701 34L488 179M502 192L567 275M503 192L508 212"
          />
          <path fill="url(#hatch)" d="M487 179L699 36L503 192L462 236Z" />
          <path fill="currentColor" d="M463 235L503 193L506 210Z" />
          <path
            d="M375 138Q534 96 714 29M384 130L491 181M405 137L492 176L674 54M482 186L697 38L565 272M496 187L567 281L694 39M505 192L708 28M484 177L460 242"
            strokeWidth="1.05"
          />
          <path
            d="M414 139L486 157M468 160L483 164M548 236L565 262L594 203M542 221L564 254M650 103L672 72M501 127L581 95"
            strokeWidth=".75"
          />
        </g>
      </g>
    </svg>
  );
}

export function Cover({ advance }: { advance: () => void }) {
  return (
    <div className="cover">
      <svg
        className="flight"
        viewBox="0 0 760 340"
        fill="none"
        stroke="currentColor"
        aria-hidden
      >
        <g className="trace">
          <path
            strokeWidth="2.2"
            pathLength="1"
            d="M-23 253C99 272 326 89 271 63C222 39 105 207 183 256C256 303 409 270 389 225C362 165 158 295 59 309C160 306 332 138 261 118C197 99 150 272 300 264Q382 260 476 190"
          />
          <path
            strokeWidth=".85"
            pathLength="1"
            d="M-33 261Q150 211 252 115C335 33 224 45 177 170S313 299 377 247C453 187 287 222 178 276Q85 319 62 305C199 276 282 140 264 130C215 88 151 240 278 259Q343 278 464 192"
          />
          <path
            strokeWidth="1.2"
            pathLength="1"
            d="M82 270Q206 208 225 132Q220 158 183 200M336 293Q379 289 432 236M377 256L478 182M434 188L463 165"
          />
        </g>
      </svg>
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
