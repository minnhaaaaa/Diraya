import { useRef, useEffect } from "react";
import { animateGrains } from "./grains";

function Savings() {
  return (
    <section id="savings" className="project-section">
      <small>Estimated monthly time savings</small>
      <h2>
        16 hours<span>.</span>
      </h2>
      <p>
        If a daily check takes 4 minutes with Diraya instead of 12 manually, six
        colleagues could save 16 hours over 20 working days.
      </p>
      <div className="roi">
        <small>Across your organisation</small>
        <h3>800 hours. AED 96,000 in staff time.</h3>
        <p>
          For 300 people, that’s 40 hours of work each day, worth AED 4,800 at
          an assumed AED 120 an hour.
        </p>
        <details>
          <summary>How the estimate works</summary>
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
            <small>Abu Dhabi / Example scenario</small>
            <h2>
              What happens next<span>?</span>
            </h2>
            <div className="handoff">
              <article>
                <small>Company Brain / Shared chat</small>
                <h3>“Where’s that exception in writing?”</h3>
                <p>
                  Ask in the same chat. Diraya points both of you to the site
                  access policy and the exception Noor shared.
                </p>
              </article>
              <article>
                <small>Dispatch / Your colleague</small>
                <h3>“Use the loading bay at Gate 2.”</h3>
                <p>
                  Noor adds the gate number to the same assignment. You can both
                  review the updated instructions before they go out.
                </p>
              </article>
              <article>
                <small>Diraya / Email draft</small>
                <h3>“Please reach Gate 2 by 5:30.”</h3>
                <p>
                  Diraya uses both the policy and your colleague’s update. You
                  review the reply and decide when to send it.
                </p>
              </article>
            </div>
          </section>
          <section className="project-section" id="calls">
            <small>Planned / Opt-in phone alerts</small>
            <h2>
              At 5:10, your phone rings<span>.</span>
            </h2>
            <blockquote>
              “The supplier just emailed. The driver won’t arrive until 6.”
            </blockquote>
            <p>
              Even when you’re away from your desk, Diraya could call when an
              urgent email puts your deadline at risk. With admin approval, you
              choose what warrants a call, verify your number and pause alerts
              whenever you like.
            </p>
          </section>
        </div>
      </div>
      <section className="project-section" id="videos">
        <small>Video guides</small>
        <h2>
          Diraya in action<span>.</span>
        </h2>
        <div className="project-grid">
          {["Setup", "Product demo"].map((name, i) => (
            <figure key={name}>
              <small>0{i + 1} / Video planned</small>
              <figcaption>{name}</figcaption>
            </figure>
          ))}
        </div>
      </section>
    </div>
  );
}
