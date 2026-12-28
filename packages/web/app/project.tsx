import { TeamsDemo } from "./teams-demo";
import { useRef, useEffect } from "react";
import { animateGrains } from "./grains";

export function Project() {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => animateGrains(root.current!), []);
  return (
    <div className="project" ref={root}>
      <div className="sequence">
        <div className="grains" aria-hidden="true">
          <canvas />
        </div>
        <section id="savings" className="project-section">
          <small>Six people · monthly estimate</small>
          <h2>16 hours saved</h2>
          <p>8 minutes each day × 6 people × 20 days</p>
        </section>
      </div>
      <section id="handoff" aria-label="Research on workplace search">
        <small>Industry estimates &amp; benchmarks</small>
        <dl>
          <div>
            <dt>62%</dt>
            <dd>
              Spend too long searching
              <a
                className="study"
                href="https://www.microsoft.com/en-us/worklab/work-trend-index/will-ai-fix-work"
                target="_blank"
                rel="noreferrer"
              >
                Microsoft survey, 2023 ↗
              </a>
            </dd>
          </div>
          <div>
            <dt>$14,000</dt>
            <dd>
              Estimated annual cost per employee
              <span>YCInsight · lost company knowledge</span>
            </dd>
          </div>
          <div>
            <dt>95%+</dt>
            <dd>
              Reported enterprise Q&amp;A accuracy
              <span>YCInsight · industry benchmark</span>
            </dd>
          </div>
        </dl>
      </section>
      <section className="project-section" id="videos">
        <small>Video guides</small>
        <h2>
          How does it work<span>?</span>
        </h2>
        <div className="project-grid">
          <figure>
            <small>01 / Video planned</small>
            <figcaption>Setup</figcaption>
          </figure>
          <figure>
            <small>02 / Prototype recording</small>
            <figcaption>
              <TeamsDemo />
            </figcaption>
          </figure>
        </div>
      </section>
    </div>
  );
}
