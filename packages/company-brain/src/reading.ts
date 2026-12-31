import { current, key, savedCandidates, type Candidate, type Database, type Hit } from "./db.ts";
import type { AuthorityLookup, Authority } from "./conflicts.ts";
import type { Library, Link, Policy, Request, Scope } from "./types.ts";
import { readableText } from "./ranking.ts";

export type ContentPolicy = (scope: Scope, text: string, kind: "question" | "page") => Promise<boolean>;
export async function permittedText(
  allow: ContentPolicy,
  scope: Scope,
  text: string,
  kind: "question" | "page",
) {
  if ((await allow(scope, text, kind)) !== true) return false;
  const readable = readableText(text);
  return readable === text || (await allow(scope, readable, kind)) === true;
}

function bindRequest(input: Request, authorize: Policy, confirm?: () => Promise<void>) {
  if (!Array.isArray(input?.audience)) throw new Error("Invalid question context");
  const { actor, assignment, assignmentRevision, purpose } = input;
  const audience: readonly string[] = Object.freeze([...input.audience]);
  if (
    [actor, assignment, assignmentRevision, purpose, ...audience].some(
      (value) => typeof value !== "string" || !value.trim(),
    )
  )
    throw new Error("Invalid question context");

  // A host may reuse its participant list. Never silently shrink or expand an in-flight request.
  const request = Object.freeze({ actor, assignment, assignmentRevision, purpose, audience });
  function assertUnchanged() {
    if (
      input.actor !== actor ||
      input.assignment !== assignment ||
      input.assignmentRevision !== assignmentRevision ||
      input.purpose !== purpose ||
      !Array.isArray(input.audience) ||
      input.audience.length !== audience.length ||
      audience.some((reader, i) => input.audience[i] !== reader)
    )
      throw new Error("Access denied");
  }
  async function allowed(scope: Scope, action: "read" | "generate" | "compare") {
    assertUnchanged();
    const approved = (await authorize(scope, action, request)) === true;
    if (confirm) await confirm();
    assertUnchanged();
    return approved;
  }
  async function check(scope: Scope, action: "read" | "generate" | "compare") {
    if (!(await allowed(scope, action))) throw new Error("Access denied");
  }
  return { request, allowed, readers: new Set([actor, ...audience]), check };
}

// A read can span only explicitly linked libraries that share one record
// namespace. Workers still process one library per connection.
export function sourceReader(
  db: Database,
  space: string,
  primary: Library,
  linked: readonly Library[],
  authorize: Policy,
  allow: ContentPolicy,
  authority?: AuthorityLookup,
) {
  const libraries = [primary, ...linked].map((library) => ({
    library,
    scope: Object.freeze({ tenant: library.tenant, drive: library.drive }),
  }));
  if (
    libraries.some(({ scope }) => scope.tenant !== primary.tenant || !scope.drive.trim()) ||
    new Set(libraries.map(({ scope }) => scope.drive)).size !== libraries.length
  )
    throw new Error("Invalid linked libraries");

  return async function open(input: Request, question: string, confirm?: () => Promise<void>) {
    const context = bindRequest(input, authorize, confirm);
    const byGeneration = new Map<string, (typeof libraries)[number]>();
    for (const entry of libraries) {
      const { scope } = entry;
      if (entry === libraries[0]) await context.check(scope, "read");
      else if (!(await context.allowed(scope, "read"))) continue;
      const source = await current(db, scope, space);
      if (!source) {
        if (entry === libraries[0]) return;
        continue;
      }
      if (entry !== libraries[0] && !(await permittedText(allow, scope, question, "question"))) continue;
      byGeneration.set(source.generation, entry);
    }
    const generations = [...byGeneration.keys()];
    function get(file: Candidate) {
      const value = byGeneration.get(file.generation);
      if (!value) throw new Error("Access denied");
      return value;
    }
    async function check(action: "read" | "generate" | "compare") {
      for (const { scope } of byGeneration.values()) await context.check(scope, action);
    }
    async function connected(action: "read" | "generate" | "compare") {
      await check(action);
      for (const [gen, { scope }] of byGeneration) {
        if (!(await permittedText(allow, scope, question, "question"))) return false;
        if ((await current(db, scope, space))?.generation !== gen) return false;
      }
      return true;
    }
    const permitted = (p: Hit) => permittedText(allow, get(p).scope, p.passage, "page");
    // Bind a decision to an exact source revision, audience and question.
    // Withdrawn pages must not act as a bridge to new evidence.
    const standing = new Map<string, Authority>();
    async function status(hit: Hit): Promise<Authority> {
      if (!authority) return "reference";
      const result = await authority(
        { ...get(hit).scope, item: hit.item, etag: hit.etag, page: hit.page },
        context.request,
        question,
      );
      if (!["authoritative", "reference", "withdrawn"].includes(result))
        throw new Error("Source authority unavailable");
      return result;
    }
    async function active(hit: Hit) {
      const id = key(hit);
      if (!standing.has(id)) standing.set(id, await status(hit));
      return standing.get(id) !== "withdrawn";
    }
    const governs = (hit: Hit) => standing.get(key(hit)) === "authoritative";
    async function visible(files: Candidate[], alreadyVisible = false) {
      const permitted = new Map<string, Link>();
      const unique = [...new Map(files.map((file) => [file.revision, file])).values()];
      // Share the existing five-request limit across files and readers. No
      // permission or metadata result survives this visibility check.
      const readers = [...context.readers];
      const size = alreadyVisible ? Math.floor(5 / Math.min(5, readers.length)) : 5;
      for (let start = 0; start < unique.length; start += size) {
        await check("read");
        let batch = unique.slice(start, start + size);
        for (let at = 0; batch.length && at < readers.length;) {
          // Check the requester first. When a file drops out, give its slots
          // to the remaining readers without exceeding five Graph requests.
          const width = at === 0 && !alreadyVisible ? 1 : Math.floor(5 / batch.length);
          const group = readers.slice(at, at + width);
          await Promise.all(batch.map(async file => {
            const { library } = get(file);
            const results = await Promise.all(group.map(reader =>
              library.inspect({ item: file.item, etag: file.etag }, reader),
            ));
            const link = permitted.get(file.revision) ?? results[0];
            if (!link || results.some(current => !current || current.title !== link.title || current.url !== link.url)) {
              permitted.delete(file.revision);
              return;
            }
            permitted.set(file.revision, { title: link.title, url: link.url });
          }));
          batch = batch.filter(file => permitted.has(file.revision));
          at += width;
        }
      }
      return permitted;
    }

    async function recheck(passages: Hit[]) {
      const links = await visible(passages, true);
      if (passages.some((p) => !links.has(p.revision))) return null;
      for (const p of passages) {
        if (!(await permitted(p))) return null;
        if (authority && (await status(p)) !== standing.get(key(p))) return null;
      }
      if (!(await connected("read"))) return null;
      const current = await savedCandidates(db, generations, passages.map(key));
      return current.length === passages.length ? links : null;
    }

    return {
      generations,
      request: context.request,
      readers: context.readers,
      get,
      check,
      connected,
      visible,
      permitted,
      active,
      governs,
      recheck,
    };
  };
}
export type ReadView = NonNullable<Awaited<ReturnType<ReturnType<typeof sourceReader>>>>;
