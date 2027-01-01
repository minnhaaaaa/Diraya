import { randomUUID } from "node:crypto";
import { companyBrain } from "./index.ts";
import { current, embeddingSpace, type Database } from "./db.ts";
import type { DirectorySession } from "./runtime.ts";
import type { ProductionHost, ProductionProfile } from "./production.ts";
import type { PlaygroundQuery, PlaygroundResult, PlaygroundSource } from "./setup-contract.ts";
import { personalMessages } from "./messages.ts";
import { permittedText } from "./reading.ts";
import { sharePoint } from "./sharepoint.ts";
import { selection } from "./sources.ts";

type Context = {
  db: Database;
  host: Pick<ProductionHost<unknown,unknown>, "tenant" | "brain">;
  http?: typeof fetch;
  library: { drive: string; host: string };
  profile: Pick<ProductionProfile, "operations" | "limits">;
  session: DirectorySession;
  active: () => Promise<boolean>;
};

// A read-only, single-reader comparison. No Teams activity, assignment, worker or write grant.
export async function compare({ db, host, http, library, profile, session, active }: Context, query?: PlaygroundQuery):
  Promise<PlaygroundResult | { sources: PlaygroundSource[] }> {
  const { actor, tenant } = session;
  const { models, allowText, orchestration, microsoftMessages, gmail, slack, github } = host.brain;
  const scope = { tenant, drive: library.drive };
  const request = Object.freeze({ actor, audience: Object.freeze([actor]), assignment: randomUUID(),
    assignmentRevision: "1", purpose: "Private read-only source comparison" });
  async function check() {
    if (tenant !== host.tenant || !actor || session.until <= Date.now() || !(await active()))
      throw new Error("Session expired");
  }
  await check();
  const policy = await orchestration(scope, request);
  if (policy && Math.min(policy.maxModelCalls, profile.limits.maxModelCalls) < 4) throw new Error("Insufficient model budget");
  if (!policy || !profile.operations.includes("read") || !profile.operations.includes("generate") ||
      !models.baseline) throw new Error("Comparison unavailable");
  const permitted = (text: string) => permittedText(allowText, scope, text, "question");
  const messages = personalMessages(db, tenant, microsoftMessages,
    text => permittedText(allowText, scope, text, "page"), { gmail, slack, github });
  const tools = policy.tools.filter(tool => profile.limits.tools.includes(tool));
  const available: PlaygroundSource[] = [];
  const selected = await selection(db, tenant, "sharepoint");
  if (tools.includes("search") && selected.resources.includes(scope.drive) &&
      await current(db, scope, embeddingSpace(models))) available.push("sharepoint");
  for (const source of ["outlook", "teams", "teamsChannels", "gmail", "slack", "github"] as const) {
    if (tools.includes(source) && (!query || query.source === source) &&
        await messages.available(source, request, check)) available.push(source);
  }
  if (!query) return { sources: available };
  const { source, question } = query;
  if (!available.includes(source) || !question.trim() || question.length > 1200 || !(await permitted(question)))
    throw new Error("Question unavailable");
  async function confirm() {
    await check();
    if (source === "sharepoint") {
      const live = await selection(db, tenant, source);
      if (live.revision !== selected.revision || !live.resources.includes(scope.drive))
        throw new Error("Source changed");
    }
  }
  const brain = companyBrain({
    db, models, allowText, orchestration, microsoftMessages, gmail, slack, github,
    library: sharePoint(scope, library.host, {
      service: async () => { throw new Error("No service grant"); },
      delegated: async (_, reader) => {
        await confirm();
        if (source !== "sharepoint" || reader !== actor) throw new Error("Access denied");
        return session.access;
      },
    }, http),
    authorize: async (target, action, q) => {
      await confirm();
      return target.tenant === tenant && target.drive === scope.drive &&
        (action === "read" || action === "generate") &&
        q?.assignment === request.assignment && q.actor === actor && q.audience.length === 1 && q.audience[0] === actor;
    },
  });
  // Never send retrieved evidence or previous answers to the baseline.
  await confirm();
  const baseline = await models.baseline(question);
  if (!(await permitted(baseline))) throw new Error("Output unavailable");
  await confirm();
  const result = source === "sharepoint" ? await brain.ask(request, question) :
    await brain.askMessages(request, source, question);
  await confirm();
  if (result.status !== "answered") return { baseline, answer: null, citations: [] };
  return {
    baseline,
    answer: result.claims.map(c => c.statement).join("\n"),
    citations: result.claims.map(({citation: c}) => ({
      title: c.title, url: c.url, ...(c.source ? {} : { page: c.page, version: c.version }),
    })).filter(c => /^https:\/\//i.test(c.url)),
  };
}
