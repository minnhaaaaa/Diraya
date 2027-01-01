import type { Models, Request } from "./types.ts";
import type { MessageReader } from "./messages.ts";
import { validatedPlan } from "./planning.ts";
import { answerProblem } from "./ranking.ts";

export type GitHubConnection = {
  // Server resolves an employee-scoped GitHub App user token and the
  // intersection of admin-approved and individually connected repositories.
  grant(tenant: string, actor: string): Promise<{
    tenant: string; actor: string; token: string; revision: string; repositories: readonly string[];
  } | null>;
  request?: typeof fetch;
};

function requireAccess(ok: unknown): asserts ok {
  if (!ok) throw new Error("Private briefing unavailable");
}
export async function githubItem(connection: GitHubConnection, tenant: string, actor: string, link: string) {
  const match = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/(issues|pull)\/([1-9]\d*)$/.exec(link);
  requireAccess(match && ![".",".."].includes(match[1]!.split("/")[1]!));
  const repo = match[1]!, pull = match[2] === "pull", number = match[3]!;
  const grant = await connection.grant(tenant,actor);
  requireAccess(grant && grant.actor === actor && grant.tenant === tenant && grant.token && grant.revision &&
    grant.repositories.includes(repo));
  const url = "https://api.github.com/repos/" + repo + (pull ? "/pulls/" : "/issues/") + number;
  const res = await (connection.request ?? fetch)(url, { headers: { Authorization: "Bearer " + grant.token,
    Accept: "application/vnd.github+json" }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000) });
  requireAccess(res.status === 200);
  const data = await res.json();
  requireAccess(data?.html_url === link && String(data.number) === number && typeof data.title === "string" &&
    typeof data.updated_at === "string" && ["open","closed"].includes(data.state) &&
    (pull ? typeof data.merged === "boolean" : !data.pull_request) &&
    (data.body === null || typeof data.body === "string"));
  const fresh = await connection.grant(tenant,actor);
  requireAccess(fresh && fresh.token && fresh.actor === actor && fresh.tenant === tenant &&
    fresh.revision === grant.revision && fresh.repositories.includes(repo));
  return { version: data.updated_at, revision: grant.revision, url: link,
    quote: [data.title, "State: " + data.state, ...(pull ? ["Merged: " + data.merged] : []),
      (data.body ?? "").slice(0,4000)].join("\n") };
}

type Channel = "teams" | "outlook";
type Page = { quote: string; url: string };
type Reader = { source: Channel | "github"; question: string; read(): Promise<Page[]> };
export async function privateBrief(tenant: string, req: Request, question: string, link: string,
    channels: readonly Channel[], github: GitHubConnection, messages: Pick<MessageReader,"available"|"search"|"reopen">,
    models: Models, permissions: () => Promise<number>, screen: (value: string, kind:"page"|"question") => Promise<boolean>) {
  requireAccess(req.audience.length === 1 && req.actor === req.audience[0] && question.trim() && question.length <= 2000 &&
    channels.length && new Set(channels).size === channels.length && channels.every(c=>c==="teams"||c==="outlook") &&
    models.plan && await screen(question,"question"));
  const check = async () => { await permissions(); };
  async function map<T,R>(items: readonly T[], fn: (item:T, index:number)=>Promise<R>) {
    const results: R[] = [];
    while (results.length < items.length) {
      const offset = results.length, width = await permissions();
      requireAccess(Number.isSafeInteger(width) && width > 0);
      results.push(...await Promise.all(items.slice(offset,offset+width).map((item,i)=>fn(item,offset+i))));
    }
    return results;
  }
  await check();
  const grants = await Promise.all(channels.map(c=>messages.available(c,req,check)));
  requireAccess(grants.every(Boolean));
  await check();
  const [item,plan] = await Promise.all([githubItem(github,tenant,req.actor,link),
    models.plan({ objective:question,constraints:[
      "The employee selected these message sources for independent checks: " + channels.join(", ") +
      ". Plan one search per selected source. The linked GitHub item is checked separately.",
    ] },channels,channels.length)]);
  const steps = validatedPlan(plan,channels.length);
  const readers: Reader[] = [{source:"github",question,async read(){
    const current = await githubItem(github,tenant,req.actor,link);
    requireAccess(current.version===item.version && current.revision===item.revision && current.quote===item.quote);
    return [current];
  }}];
  const other = await map(channels,async (source,i):Promise<Reader>=>{
    const step = steps.find(s=>s.tool===source);
    requireAccess(step && !step.dependencies.length && step.query && await screen(step.query,"question") &&
      await screen(step.question,"question"));
    const found = await messages.search(source,req,check,step.query,grants[i]!,false,undefined,false,step.question);
    const keys=[...found.keys()];
    requireAccess(keys.length);
    return {source,question:step.question,async read(){
      const pages=await messages.reopen(req,keys,check,channels);
      return keys.map(k=>{
        const page=pages.get(k);
        requireAccess(page && page.quote===found.get(k)?.quote && page.url===found.get(k)?.url);
        return page;
      });
    }};
  });
  readers.push(...other);
  // Check all current originals before each provider stage and final disclosure.
  async function originals() {
    await check();
    const sets = await map(readers,r=>r.read());
    for (const pages of sets) for (const page of pages) requireAccess(await screen(page.quote,"page"));
    await check();
    return sets;
  }
  const pages = await originals();
  const results = await map(readers,async (reader,i)=>{
    const claims = await models.generate(reader.question,pages[i]!.map((p,j)=>({id:j+1,text:p.quote})));
    requireAccess(claims.length===1);
    const claim = claims[0]!, page = pages[i]![claim.evidence-1];
    requireAccess(page && page.quote===claim.quote && !answerProblem(reader.question,claim.statement,claim.quote)
      && await screen(claim.statement,"question"));
    return {source:reader.source,statement:claim.statement,url:page.url,quote:page.quote};
  });
  await originals();
  const verified = await map(results,(r,i)=>models.verify(readers[i]!.question,
    [{statement:r.statement,quote:r.quote}]));
  requireAccess(verified.every(v=>v.length===1 && v[0]===true));
  await originals();
  return results.map(({source,statement,url})=>({source,statement,url}));
}
