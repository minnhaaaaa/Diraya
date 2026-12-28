import { TeamsDemo } from "./teams-demo";
import { useRef, useEffect } from "react";
import { animateGrains } from "./grains";

function Savings() {
  return (
    <section id="savings" className="project-section">
      <small>How much time could six people save each month?</small>
      <h2>
        16 hours<span>.</span>
      </h2>
      <p>
        If six colleagues each save 8 minutes a day finding past bid documents,
        that’s 16 hours over 20 working days. This monthly estimate counts
        search time alone and overlaps with the tender estimate.
      </p>
      <div className="lookup">
        <small>One bid document · Example times</small>
        <div>
          Search emails, chats and reports <b>12 min</b>
        </div>
        <div>
          Ask Diraya and check the sources <b>4 min</b>
        </div>
      </div>
      <div className="roi">
        <small>What if 300 people saved 8 minutes a day?</small>
        <h3>800 hours a month. AED 96,000 in staff time.</h3>
        <p>
          For 300 people, that’s 40 hours of work each day, worth AED 4,800 at
          an assumed AED 120 an hour.
        </p>
        <details>
          <summary>How did we work this out?</summary>
          <p>
            300 people × 8 minutes × 20 working days ÷ 60 = 800 hours. At an
            assumed AED 120 per hour, that time is worth AED 96,000.
          </p>
          <p>
            These figures illustrate the value of time available for other work.
            Actual time savings and costs will vary. The estimate excludes
            software costs and does not predict a reduction in payroll.
          </p>
        </details>
      </div>
    </section>
  );
}

export function Project() {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => animateGrains(root.current!), []);
  return (
    <div className="project" ref={root}>
      <div className="sequence">
        <div className="grains" aria-hidden="true">
          <canvas />
        </div>
        <div>
          <Savings />
          <section className="project-section" id="handoff">
            <small>Company Brain</small>
            <h2>
              What does it cost when answers are hard to find<span>?</span>
            </h2>
            <div className="handoff">
              <article>
                <small>Microsoft Work Trend Index · 2023</small>
                <h3>62%</h3>
                <p>
                  of people surveyed said they spend too much time looking for
                  information. Microsoft surveyed 31,000 people in 31 countries.
                </p>
                <a
                  className="study"
                  href="https://www.microsoft.com/en-us/worklab/work-trend-index/will-ai-fix-work"
                  target="_blank"
                  rel="noreferrer"
                >
                  Read the survey ↗
                </a>
              </article>
              <article>
                <small>YCInsight · Annual cost per employee</small>
                <h3>$14,000</h3>
                <p>
                  YCInsight estimates that companies lose this much per employee
                  each year when information is hard to find or use. Actual
                  savings with Diraya have yet to be measured.
                </p>
              </article>
              <article>
                <small>YCInsight · Enterprise Q&amp;A</small>
                <h3>95%+</h3>
                <p>
                  YCInsight reports this accuracy in tests where AI answered
                  company questions using linked records. Diraya has yet to be
                  tested at this scale.
                </p>
              </article>
            </div>
          </section>
          <section className="project-section" id="calls">
            <small>Planned / Opt-in phone alerts</small>
            <h2>
              What if I miss an urgent email<span>?</span>
            </h2>
            <blockquote>
              “Omar, the client just emailed written approval for both
              contractors. The bid is due in an hour. Can you review it now?”
            </blockquote>
            <p>
              We plan to let Diraya call you. If your admin turns this on, you
              choose which emails are urgent enough for a call. You can pause
              calls at any time.
            </p>
          </section>
        </div>
      </div>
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
