import { Plus } from "@phosphor-icons/react";

function Savings() {
  return (
    <section id="savings" className="project-section">
      <small>Estimated monthly time savings</small>
      <h2>16 hours<span>.</span></h2>
      <p>
        Assumes 120 policy searches per team each month at 12 minutes manually
        or 4 minutes with Diraya, including review.
      </p>
    </section>
  );
}

export function Project() {
  return (
    <div className="project">
      <Savings />
      <section className="project-section" id="results">
        <small>Development tests / December 2026</small>
        <h2>
          What we’ve tested<span>.</span>
        </h2>
        <div className="measurements">
          <article>
            <strong>4/4</strong>
            <h3>Answers verified</h3>
            <p>
              Two English and two Arabic answers cited the expected page and
              version of one 12-page guide in a controlled library.
            </p>
          </article>
          <article>
            <strong>2.03 s</strong>
            <h3>Median generation time</h3>
            <p>
              Across those four Gemini requests, excluding retrieval, access
              checks and verification. Two verification requests needed a retry.
            </p>
          </article>
          <article>
            <strong>1 search</strong>
            <h3>Shared by two AI reviewers</h3>
            <p>
              In a separate simulation, two agents asked for the same missing
              fact. Both used the result of a single lookup.
            </p>
          </article>
        </div>
        <details>
          <summary>
            What failed and what changed
            <Plus />
          </summary>
          <p>
            On 24 December, Gemini 3.1 Flash-Lite verified all four answers
            above after one timeout and one service error during verification.
            The separate two-reviewer test on 28 December used 15 simulated
            model calls across four steps and one revision.
          </p>
          <p>
            In another test, three of four answerable questions passed. Diraya
            withheld both answers with missing evidence, but its verifier missed
            an Arabic reply that dropped “every reader” from an access rule.
          </p>
          <p>
            After tightening the scope checks and changing how verification
            retries work, a focused Arabic retest passed all three cases. Two
            answers cited the correct pages, one preserved “كل قارئ”, and Diraya
            declined the unsupported question. The samples differ, so we can’t
            infer an overall accuracy rate.
          </p>
        </details>
        <details>
          <summary>
            How we’ll measure team impact
            <Plus />
          </summary>
          <p>
            We’ll compare employees finding and citing a current policy manually
            and with Diraya, using matched English and Arabic questions. We’ll
            count verified completions out of all eligible assignments and track
            whether teammates have to repeat context at handoff.
          </p>
          <p>
            We’ll compare elapsed time and hands-on minutes, wrong answers and
            citations, and the share of work people edit, approve or take over.
            Cost per verified completion will include failed attempts and
            retries. These employee results are still pending.
          </p>
        </details>
      </section>
      <section className="project-section project-grid" id="calls">
        <div>
          <small>Planned / Opt-in phone alerts</small>
          <h2>
            When an email can’t wait<span>.</span>
          </h2>
        </div>
        <div>
          <blockquote>
            “Call me if a supplier says today’s delivery will be late.”
          </blockquote>
          <p>
            With admin approval, you’ll be able to connect your inbox, verify
            your number and tell Diraya what’s urgent. If a delay puts the
            deadline at risk, Diraya will call you even when Teams is closed.
            You can pause alerts at any time.
          </p>
        </div>
      </section>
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
