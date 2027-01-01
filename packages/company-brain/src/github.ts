import type { ExternalHit, Reference } from "./connected.ts";
import { readMessages } from "./connected.ts";
import { terms } from "./ranking.ts";
import { githubRepository } from "./source-contract.ts";

// Every path is built here from an approved repository. Never follow a URL
// that GitHub returns. The reader only sends GET requests.
type Reader = {
  // An optional read returns undefined when GitHub hides the item or it is gone.
  get: (repository: string, path: string, optional?: boolean) => Promise<any>;
  resources: () => Promise<readonly string[]>;
  passage: (ref: Reference, title: string, url: string, version: string, text: string, partial: boolean) => ExternalHit[];
};
type Words = { topic: string[]; question: string[] };
function need(ok: unknown): asserts ok {
  if (!ok) throw new Error("GitHub content unavailable");
}
const limit = 6;
const recentWindow = 50;
const windowSize = 2200;
const sha = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const changes = /\b(?:latest|newest|recent(?:ly)?|today|yesterday|(?:this|last|past) (?:week|month)|chang(?:e|es|ed|ing)|commit(?:s|ted)?|updat(?:e|es|ed)|pushed|merged)\b|(?<!\p{L})(?:آخر|أحدث|مؤخر[اً]*|اليوم|أمس|(?:هذا|الماضي)|الأسبوع|الشهر|(?:ال)?(?:تغيير|تعديل|تحديث)(?:ات)?)(?!\p{L})/giu;
// Likely key material never leaves GitHub, even if a repository contains it.
const keyFile = /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.npmrc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)|[^/]+\.(?:pem|key|p12|pfx|jks))$/iu;

const same = (value: unknown, expected: string) => typeof value === "string" && value.toLowerCase() === expected;
const text = (value: unknown) => typeof value === "string" ? value : "";
function encoded(path: string) {
  const parts = path.split("/");
  need(path.length <= 1024 && parts.every(p => p && p !== "." && p !== ".." && !/[\x00-\x1f\\]/u.test(p)));
  return parts.map(encodeURIComponent).join("/");
}

// Whole lines where possible, so a citation can link to the exact lines.
function windows(content: string) {
  const result: { text: string; from: number; to: number }[] = [];
  let body = "", from = 1;
  const lines = content.replace(/\r?\n$/u, "").split(/\r?\n/u);
  const close = (to: number) => {
    if (body.trim()) result.push({ text: body, from, to });
    body = "";
  };
  for (const [i, line] of lines.entries()) {
    if (body && body.length + line.length + 1 > windowSize) close(i);
    if (!body) from = i + 1;
    if (line.length > windowSize) {
      for (let at = 0; at < line.length; at += windowSize) {
        body = line.slice(at, at + windowSize);
        close(i + 1);
      }
    } else body += line + "\n";
  }
  close(lines.length);
  return result;
}

export function githubReader({ get, resources, passage }: Reader) {
  async function file(repo: string, path: string, selected?: number, wanted?: Words) {
    const target = encoded(path);
    if (keyFile.test(path)) return [];
    const record = await get(repo, "/contents/" + target, true);
    // A search index can briefly list a file that is no longer there.
    if (!record) return [];
    need(record?.path === path && sha.test(record.sha));
    // Directories, submodules, large files and binary content are not evidence.
    if (record.type !== "file" || record.encoding !== "base64" || typeof record.content !== "string") return [];
    const bytes = Buffer.from(record.content, "base64");
    need(bytes.length === record.size);
    let content: string;
    try { content = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return []; }
    if (content.includes("\0")) return [];
    const parts = windows(content);
    let index = selected ?? 0;
    if (selected === undefined) {
      const scores = parts.map(p => {
        const found = new Set(terms(p.text));
        const count = (words: string[] = []) => words.filter(word => found.has(word)).length;
        // The searched topic outweighs ordinary words in the question.
        return count(wanted?.topic) * 50 + count(wanted?.question);
      });
      index = Math.max(0, scores.indexOf(Math.max(...scores)));
    }
    const part = parts[index];
    if (!part) return [];
    const lines = "L" + part.from + "-L" + part.to;
    return passage({ chat: repo, id: "file/" + index + "/" + path }, repo + "/" + path,
      "https://github.com/" + repo + "/blob/HEAD/" + target + "?plain=1#" + lines, record.sha,
      "File " + path + ", lines " + part.from + " to " + part.to + "\n" + part.text, parts.length > 1);
  }

  async function commit(repo: string, id: string) {
    need(sha.test(id));
    const record = await get(repo, "/commits/" + id + "?per_page=30", true);
    if (!record) return [];
    const details = record?.commit;
    need(record?.sha === id && typeof details?.message === "string");
    const files: unknown[] = Array.isArray(record.files) ? record.files : [];
    const changed = files.map((f: any) => text(f?.status) + " " + text(f?.filename)).join("\n");
    // The name and login are enough to answer. Omit the author's email address.
    const author = [text(details.author?.name), record.author?.login && "@" + record.author.login].filter(Boolean).join(" ");
    return passage({ chat: repo, id: "commit/" + id }, details.message.split("\n", 1)[0] || "Commit " + id.slice(0, 7),
      "https://github.com/" + repo + "/commit/" + id, id,
      ["Commit " + id.slice(0, 7) + " in " + repo, "Date " + text(details.author?.date), "Author " + author,
        details.message, changed && "Changed files\n" + changed].filter(Boolean).join("\n"), files.length >= 30);
  }

  async function issue(repo: string, number: string) {
    need(/^[1-9]\d{0,9}$/u.test(number));
    const record = await get(repo, "/issues/" + number, true);
    if (!record) return [];
    // A transferred issue belongs to another repository.
    need(String(record?.number) === number && typeof record.title === "string" && typeof record.updated_at === "string" &&
      same(record.repository_url, "https://api.github.com/repos/" + repo));
    const pull = !!record.pull_request;
    const state = pull && record.pull_request.merged_at ? "merged " + record.pull_request.merged_at : text(record.state);
    return passage({ chat: repo, id: "issue/" + number }, "#" + number + " " + record.title,
      "https://github.com/" + repo + (pull ? "/pull/" : "/issues/") + number, record.updated_at,
      [(pull ? "Pull request #" : "Issue #") + number + " in " + repo, "Status " + state,
        "Opened " + text(record.created_at) + " by @" + text(record.user?.login), "Updated " + record.updated_at,
        record.title, text(record.body)].join("\n"), !!record.comments);
  }

  async function open(ref: Reference, words?: Words) {
    need(githubRepository(ref.chat) && !ref.file && ref.page === undefined);
    const [, kind, rest] = /^(file|commit|issue)\/(.+)$/su.exec(ref.id) ?? [];
    if (kind === "commit") return commit(ref.chat, rest!);
    if (kind === "issue") return issue(ref.chat, rest!);
    const found = kind === "file" && /^(\d{1,5})\/(.+)$/su.exec(rest!);
    need(found);
    return file(ref.chat, found[2]!, words ? undefined : Number(found[1]), words);
  }

  // Candidates only. Each original is opened again with a fresh grant.
  async function candidates(repo: string, query: string, question: string) {
    // Another approved repository can still answer when this one is private
    // to other employees. Any other failure stops the whole search.
    const details = await get(repo, "", true);
    if (!details) return [];
    need(same(details.full_name, repo));
    const wanted = (query + " " + question).search(changes) >= 0;
    const topic = terms(query.replace(changes, " "));
    const ref = (id: string): Reference => ({ chat: repo, id });
    const find = async (kind: string, extra = "") => {
      // Quoted words cannot add a qualifier or reach another repository.
      const q = '"' + query.replaceAll('"', " ") + '" repo:' + repo + extra;
      const result = await get(repo, "search:" + kind + "?" + new URLSearchParams({ q, per_page: String(limit) }));
      need(Array.isArray(result?.items) && result.items.length <= limit);
      return result.items as any[];
    };
    const issues = (rows: any[]) => rows.filter(row =>
      Number.isSafeInteger(row?.number) && same(row.repository_url, "https://api.github.com/repos/" + repo))
      .map(row => ref("issue/" + row.number));
    const latest = await get(repo, "/commits?per_page=" + recentWindow);
    need(Array.isArray(latest) && latest.length <= recentWindow && latest.every(row => sha.test(row?.sha)));
    const matching = topic.length ? latest.filter(row => {
      const words = new Set(terms([row.commit?.message, row.commit?.author?.name, row.author?.login].map(text).join(" ")));
      return topic.every(word => words.has(word));
    }) : [];
    let commits = (matching.length ? matching : wanted ? latest : []).slice(0, limit).map(row => ref("commit/" + row.sha));
    const updated = wanted && details.has_issues !== false
      ? issues(await get(repo, "/issues?state=all&sort=updated&direction=desc&per_page=" + limit)) : [];
    if (!topic.length) return [commits, updated];
    const [code, open, pulls] = await readMessages([["code"], ["issues", " is:issue"], ["issues", " is:pull-request"]] as const,
      ([kind, extra]) => find(kind, extra));
    if (!commits.length) commits = (await find("commits")).filter(row =>
      sha.test(row?.sha) && same(row.repository?.full_name, repo)).map(row => ref("commit/" + row.sha));
    const files = code!.filter(row => typeof row?.path === "string" && same(row.repository?.full_name, repo) && !keyFile.test(row.path))
      .map(row => ref("file/0/" + row.path));
    return wanted ? [commits, commits.slice(1), issues(pulls!), issues(open!), updated, files]
      : [files, issues(pulls!), issues(open!), commits];
  }

  async function search(query: string, question = "") {
    need(query.trim());
    const lists: Reference[][] = [];
    for (const repo of await resources()) lists.push(...await candidates(repo, query, question));
    // Take one from each kind and repository before a second from any.
    const chosen = new Map<string, Reference>();
    for (let i = 0; i < limit; i++)
      for (const list of lists) {
        const ref = list[i];
        if (ref && chosen.size < limit) chosen.set(ref.chat + ":" + ref.id, ref);
      }
    const words = { topic: [...new Set(terms(query))], question: [...new Set(terms(question))] };
    return (await readMessages([...chosen.values()], ref => open(ref, words))).flat();
  }
  return { search, open: (ref: Reference) => open(ref) };
}
