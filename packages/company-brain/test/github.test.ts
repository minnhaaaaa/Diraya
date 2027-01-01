import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { assignmentMemory, companyBrain, type Library, type Models } from "../src/index.ts";
import { connectedMessages, type Reference } from "../src/connected.ts";
import { interpreter, openingIntent } from "../src/intake.ts";
import { requestedSource } from "../src/planning.ts";
import { githubRepository } from "../src/source-contract.ts";

const repo = "sample/handbook", hidden = "sample/finance", other = "sample/unapproved";
const id = (n: number) => n.toString(16).padStart(40, "0");
const fact = "Backups are kept for 35 days.";
const request = { actor: "reader", audience: ["reader"], assignment: "a", assignmentRevision: "1", purpose: "question" };

// Invented repositories and people only. Unknown paths fail the test.
function provider() {
  const state = {
    body: "# Backups\n\n" + fact + "\n", fileSha: id(900), updated: "2026-12-30T10:00:00Z", mergedAt: null as string | null,
    calls: [] as string[], queries: [] as string[], reply: undefined as ((path: string) => Response | undefined) | undefined,
    commits: [
      { sha: id(1), name: "Noor Sample", login: "noor-sample", message: "Keep backups for 35 days\n\nAgreed with operations.", date: "2026-12-31T09:00:00Z" },
      { sha: id(2), name: "Sami Example", login: "sami-example", message: "Correct a heading", date: "2026-12-30T09:00:00Z" },
    ],
  };
  const api = (name: string) => "https://api.github.com/repos/" + name;
  const issue = (number: number) => ({ number, title: number === 7 ? "Backup restore fails" : "Extend backup retention",
    body: "Steps for issue " + number, state: number === 7 ? "open" : "closed", user: { login: "noor-sample" },
    created_at: "2026-12-29T10:00:00Z", updated_at: state.updated, comments: 0, repository_url: api(repo),
    ...(number === 8 ? { pull_request: { merged_at: state.mergedAt } } : {}) });
  const http: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(init?.method, "GET");
    assert.equal(init?.body, undefined);
    assert.equal(init?.redirect, "error");
    assert.equal(headers.get("authorization"), "Bearer scoped");
    assert.equal(headers.get("x-github-api-version"), "2026-03-10");
    state.calls.push(url.pathname);
    const custom = state.reply?.(url.pathname);
    if (custom) return custom;
    const commit = (c: typeof state.commits[number]) => ({ sha: c.sha, author: { login: c.login },
      commit: { message: c.message, author: { name: c.name, email: "private@sample.example", date: c.date } },
      files: [{ filename: "docs/backups.md", status: "modified" }] });
    const root = "/repos/" + repo;
    if (url.pathname === "/repos/" + hidden) return new Response("{}", { status: 404 });
    if (url.pathname === root) return Response.json({ full_name: "Sample/Handbook", has_issues: true });
    if (url.pathname === root + "/commits") return Response.json(state.commits.map(commit));
    const found = state.commits.find(c => url.pathname === root + "/commits/" + c.sha);
    if (found) return Response.json(commit(found));
    if (url.pathname === root + "/contents/docs/backups.md") return Response.json({ type: "file", path: "docs/backups.md",
      sha: state.fileSha, encoding: "base64", size: Buffer.byteLength(state.body),
      content: Buffer.from(state.body).toString("base64").replace(/(.{60})/g, "$1\n") });
    if (url.pathname === root + "/issues") return Response.json([issue(7), issue(8)]);
    if (/\/issues\/[78]$/.test(url.pathname)) return Response.json(issue(Number(url.pathname.slice(-1))));
    const q = url.searchParams.get("q")!;
    state.queries.push(url.pathname + " " + q);
    if (url.pathname === "/search/code") return Response.json({ items: [
      { path: "secret.md", repository: { full_name: other } },
      { path: "config/.env.production", repository: { full_name: repo } },
      { path: "docs/backups.md", repository: { full_name: "Sample/Handbook" } },
    ] });
    if (url.pathname === "/search/issues") {
      assert.match(q, /is:(?:issue|pull-request)$/);
      return Response.json({ items: q.endsWith("is:issue")
        ? [issue(7), { ...issue(7), number: 9, repository_url: api(other) }] : [issue(8)] });
    }
    if (url.pathname === "/search/commits") return Response.json({ items: [{ sha: id(3), repository: { full_name: other } }] });
    throw new Error("Unexpected request " + url.pathname);
  };
  return { state, http };
}

function reader(resources = [repo]) {
  const { state, http } = provider();
  const access = { revoked: false, resources };
  const grant = async () => {
    if (access.revoked) throw new Error("Access changed");
    return { tenant: "org", actor: "reader", revision: "1", selectionRevision: "2", subject: "42", token: "scoped", resources: access.resources };
  };
  const messages = connectedMessages({ source: "github", tenant: "org", request, access: grant,
    config: { delegated: grant, request: http } });
  const search = async (query: string, question = "") => (await messages.search(query, true, undefined, question)).hits;
  return { state, access, search, reopen: (ref: Reference) => messages.reopen(ref) };
}

test("a topic finds code, issues and pull requests in the approved repository with links to the originals", async () => {
  const github = reader();
  const hits = await github.search("backups", "How long are backups kept?");
  assert.deepEqual(hits.map(h => h.page.url), [
    "https://github.com/sample/handbook/blob/HEAD/docs/backups.md?plain=1#L1-L3",
    "https://github.com/sample/handbook/pull/8",
    "https://github.com/sample/handbook/issues/7",
    "https://github.com/sample/handbook/commit/" + id(1),
  ]);
  assert.ok(hits[0]!.page.quote.includes(fact));
  assert.ok(hits.every(h => h.page.source === "github" && !h.page.attachment));
  assert.match(hits[3]!.page.quote, /Author Noor Sample @noor-sample[\s\S]*modified docs\/backups\.md/);
  assert.doesNotMatch(JSON.stringify(hits), /private@sample|unapproved|\.env/);
  assert.ok(github.state.queries.every(q => q.includes("repo:" + repo)));
  for (const hit of hits) assert.deepEqual((await github.reopen(hit.ref)).hit, hit);
});

test("questions about recent changes use the commit list and recent issues, in English and Arabic", async () => {
  for (const [query, question] of [["this week", "What changed this week?"], ["آخر التغييرات", "ما هي آخر التغييرات؟"]] as const) {
    const github = reader();
    const hits = await github.search(query, question);
    assert.match(hits[0]!.page.quote, /Date 2026-12-31/);
    assert.ok(hits.some(h => h.page.url.endsWith("/commit/" + id(2))));
    assert.ok(hits.some(h => h.page.url.endsWith("/issues/7")));
    assert.deepEqual(github.state.queries, []);
  }
  const named = reader();
  const hits = await named.search("Noor", "What did Noor change this week?");
  assert.deepEqual(hits.filter(h => h.ref.id.startsWith("commit/")).map(h => h.ref.id), ["commit/" + id(1)]);
});

test("an inaccessible repository is skipped, while limits, rejected tokens and wrong records stop the search", async () => {
  const mixed = reader([hidden, repo]);
  assert.ok((await mixed.search("backups")).length);
  assert.ok(mixed.state.calls.filter(path => path.includes(hidden)).length === 1);
  assert.deepEqual(await reader([hidden]).search("backups"), []);
  for (const response of [
    () => new Response("{}", { status: 401 }), () => new Response("{}", { status: 429 }),
    () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } }),
    () => new Response("{}", { status: 403, headers: { "retry-after": "60" } }),
    () => Response.json({ full_name: other }),
  ]) {
    const github = reader();
    github.state.reply = path => path === "/repos/" + repo ? response() : undefined;
    await assert.rejects(github.search("backups"));
  }
  for (const [path, body] of [
    ["/repos/" + repo + "/commits/" + id(1), { sha: id(2), commit: { message: "Other" } }],
    ["/repos/" + repo + "/issues/7", { number: 7, title: "Moved", updated_at: "now", repository_url: "https://api.github.com/repos/" + other }],
    ["/repos/" + repo + "/contents/docs/backups.md", { type: "file", path: "other.md", sha: id(5) }],
  ] as const) {
    const github = reader();
    github.state.reply = p => p === path ? Response.json(body) : undefined;
    await assert.rejects(github.search("backups"));
  }
});

test("withdrawn repositories, revoked access and crafted references never reach GitHub", async () => {
  const github = reader();
  const [hit] = await github.search("backups");
  github.access.resources = ["sample/website"];
  const before = github.state.calls.length;
  await assert.rejects(github.reopen(hit!.ref));
  github.access.revoked = true;
  await assert.rejects(github.reopen(hit!.ref), /Access changed/);
  await assert.rejects(github.search("backups"), /Access changed/);
  github.access.revoked = false;
  github.access.resources = [repo];
  for (const ref of ["file/0/../../finance/contents/a", "file/0/docs//a", "file/a", "commit/main", "issue/7/lock", "issue/0", "branch/main"])
    await assert.rejects(github.reopen({ chat: repo, id: ref }), Error, ref);
  await assert.rejects(github.reopen({ chat: "sample/../finance", id: "issue/7" }));
  assert.equal(github.state.calls.length, before);
  // A quoted qualifier stays literal text.
  await github.search('x" repo:' + other + ' "');
  assert.ok(github.state.queries.every(q => (q.match(/"/g) ?? []).length === 2 && q.split('"')[2]!.trim().startsWith("repo:" + repo)));
});

test("a long file cites the matching lines, and binary, large or deleted files supply no evidence", async () => {
  const github = reader();
  github.state.body = Array.from({ length: 400 }, (_, i) => "Ordinary line number " + i).join("\n") + "\n" + fact + "\n";
  const [hit] = await github.search("backups");
  assert.ok(hit!.page.quote.includes(fact) && hit!.page.partial);
  const [, from, to] = /#L(\d+)-L(\d+)$/.exec(hit!.page.url)!;
  assert.ok(Number(from) > 300 && Number(from) <= 401 && Number(to) >= 401);
  assert.deepEqual((await github.reopen(hit!.ref)).hit, hit);
  const path = "/repos/" + repo + "/contents/docs/backups.md";
  for (const reply of [
    () => Response.json({ type: "file", path: "docs/backups.md", sha: id(5), encoding: "none", content: "", size: 2_000_000 }),
    () => Response.json({ type: "file", path: "docs/backups.md", sha: id(5), encoding: "base64", content: "AAEC", size: 3 }),
    () => Response.json({ type: "submodule", path: "docs/backups.md", sha: id(5) }),
    () => new Response("{}", { status: 404 }),
  ]) {
    github.state.reply = p => p === path ? reply() : undefined;
    assert.ok((await github.search("backups")).every(h => !h.ref.id.startsWith("file/")));
  }
});

test("repository names are exact, and private intake can route a question to GitHub", async () => {
  for (const name of [repo, "a/b", "a-b/c.d_e"]) assert.ok(githubRepository(name), name);
  for (const name of ["sample", "sample/*", "Sample/Handbook", "sample/..", "sample/.", "-a/b", "a--b/c", "a/b/c", "a/b?x", "a b/c", ""])
    assert.ok(!githubRepository(name), name);
  const message = "what did noor change in the github repo";
  const model = interpreter(async (prompt) => {
    assert.match(String(prompt), /pull requests and GitHub issues use github/);
    return { source: "github", query: "noor", when: "recent", details: "general", parts: [], intent: "question" };
  }, true);
  const { parsed } = openingIntent(message, await model(message, "private"));
  assert.deepEqual(requestedSource(parsed!), { source: "github", query: "noor", unsupported: false, semantic: true });
});

test("an answer from GitHub is verified, stored without content and withdrawn when the source or approval changes", async t => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  for (const name of ["schema.sql", "assignments.sql"]) await db.exec(await readFile(new URL("../" + name, import.meta.url), "utf8"));
  const approve = (resources: string[]) => db.query(
    "INSERT INTO brain_source_changes(tenant,source,actor,resources) VALUES ('org','github','admin',$1)", [resources]);
  await approve([repo]);
  const { state, http } = provider();
  const yes = async () => true;
  const grant = { resources: [repo] };
  const library: Library = { tenant: "org", drive: "docs", changes: async () => ({ changes: [], cursor: "1", more: false }),
    download: async () => null, isCurrent: yes, inspect: async () => null };
  const question = "How long are backups kept?";
  const models: Models = { space: "test", dimensions: 2, embed: async texts => texts.map(() => [1, 0]),
    plan: async () => [{ tool: "github", question, query: "backups", dependencies: [] }],
    generate: async (_, pages) => {
      const page = pages.find(p => p.text.includes(fact))!;
      return [{ evidence: page.id, statement: fact, quote: fact }];
    },
    verify: async () => [true] };
  const brain = companyBrain({ library, db, models, authorize: yes, allowText: yes,
    github: { request: http, delegated: async (_, q) => ({ tenant: "org", actor: q.actor, token: "scoped", revision: "1", subject: "42", ...grant }) },
    orchestration: async () => ({ revision: "1", tools: ["github"], parallelism: 1, maxModelCalls: 12, maxSteps: 2 }) });
  const memory = assignmentMemory({ db, chat: { tenant: "org", actor: "reader", conversation: "own" }, authorize: yes, allowText: yes });
  const start = (key: string) => memory.start(key, { objective: question, constraints: [], purpose: "review", completionCheck: "Confirm" }, null);
  const assignment = await start("one");
  const report = await brain.orchestrate(memory, assignment);
  assert.equal(report.status, "verified", JSON.stringify(report));
  const citation = report.steps[0]!.citations[0]!;
  assert.equal(citation.source, "github");
  assert.equal(citation.url, "https://github.com/sample/handbook/blob/HEAD/docs/backups.md?plain=1#L1-L3");
  const saved = JSON.stringify((await db.query("SELECT * FROM assignment_runs")).rows);
  assert.doesNotMatch(saved, /35 days|scoped|Noor/);
  state.body = state.body.replace("35", "14");
  state.fileSha = id(901);
  assert.notEqual((await brain.orchestrate(memory, assignment)).status, "verified");
  grant.resources = [repo, other];
  assert.ok(!(await brain.discover(memory, await start("two"))).artifacts.tools.includes("github"));
  grant.resources = [repo];
  assert.ok((await brain.discover(memory, await start("three"))).artifacts.tools.includes("github"));
  await approve([]);
  assert.ok(!(await brain.discover(memory, await start("four"))).artifacts.tools.includes("github"));
});
