import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { companyBrain, workersAI, type Library, type Models, type Request } from "../src/index.ts";
import { GenerationUnavailable, VerificationUnavailable } from "../src/answers.ts";
import { ExpiredCursor } from "../src/sharepoint.ts";
import { terms } from "../src/ranking.ts";
import { pdf } from "./pdf.ts";

const user: Request = {
  actor: "a",
  audience: ["a"],
  assignment: "one",
  assignmentRevision: "r1",
  purpose: "test",
};
const group = { ...user, audience: ["a", "b"] };
const noAnswer = { status: "insufficient_evidence" };

test("hybrid retrieval across real PostgreSQL, pgvector and PDF extraction", async (t) => {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  const schema = await readFile(new URL("../schema.sql", import.meta.url), "utf8");
  await db.exec(schema);
  await db.exec(schema);
  const docs = new Map([
    ["a", "Alpha"],
    ["b", "Beta"],
    ["c", "Gamma"],
  ]);
  let version = "v1",
    revoked = false,
    expired = false;
  let calls = 0;
  const library: Library = {
    tenant: "org",
    drive: "drive",
    async changes() {
      if (expired) throw new ExpiredCursor();
      return {
        more: false,
        cursor: "next",
        changes: [...docs.keys()].map((item) => ({ item, etag: version })),
      };
    },
    async isCurrent(f) {
      return f.etag === version;
    },
    async download(f) {
      return pdf(docs.get(f.item)!);
    },
    async inspect(f, reader) {
      if (revoked || f.etag !== version || (reader === "b" && f.item !== "a")) return null;
      return { title: f.item, url: "https://example.org/" + f.item };
    },
  };
  const seen: string[][] = [];
  const models: Models = {
    space: "test",
    dimensions: 2,
    async embed(values) {
      // Exact search favours Alpha. Cosine search favours Beta.
      return values.map((x) => (x === "Alpha" ? [0, 1] : x === "Gamma" ? [-1, 0] : [1, 0]));
    },
    async verify(_, claims) {
      return claims.map(() => true);
    },
    async generate(_, evidence) {
      calls++;
      seen.push(evidence.map((p) => p.text));
      return [{ statement: "result", evidence: 1, quote: evidence[0]!.text }];
    },
  };
  const options = { db, library, models, authorize: async () => true, allowText: async () => true };
  const brain = companyBrain(options);
  await brain.connect();
  await brain.syncPage();
  await t.test("a shared quota pause preserves the PDF retry budget and resumes after reset", async () => {
    let reset: number | undefined;
    let attempts = 0;
    const paused = companyBrain({ ...options, models: {
      ...models, pausedUntil: () => reset,
      async embed() {
        attempts++;
        reset = Date.now() + 60_000;
        throw new Error("Daily AI allowance exhausted");
      },
    } });
    assert.equal(await paused.indexNext(), "idle");
    assert.equal(await paused.indexNext(), "idle");
    assert.equal(attempts, 1);
    const status = await db.query("SELECT attempts, retry_at>now() AS paused FROM brain_files ORDER BY item");
    assert.deepEqual(status.rows, [true,false,false].map(paused => ({ attempts: 0, paused })));
    // Advance the deferred lease without sleeping or changing the database clock.
    await db.query("UPDATE brain_files SET retry_at=now() WHERE retry_at>now()");
  });
  for (const item of docs.keys()) assert.equal(await brain.indexNext(), "indexed", item);
  await t.test(
    "English keyword and cosine results fuse by chunk. Arabic tokens survive SQL search",
    async () => {
      const result = await brain.ask(user, "Alpha?");
      assert.equal(result.status, "answered");
      assert.equal(result.claims[0]!.citation.quote, "Alpha");
      assert.equal(result.claims[0]!.citation.page, 1);
      assert.equal(result.claims[0]!.citation.version, "v1");
      assert.equal(seen[0]![1], "Beta");
      await brain.ask(user, "مرادف");
      assert.equal(seen[1]![0], "Beta");
      const arabic = await db.query<{ matched: boolean }>(
        "SELECT to_tsvector('english',$1) @@ to_tsquery('english',$2) AS matched",
        [terms("دليل الإجازات").join(" "), terms("الاجازات").join(" ")],
      );
      assert.equal(arabic.rows[0]?.matched, true);
    },
  );

  await t.test("bilingual answers must be grounded, answer the question and use its language", async () => {
    const reasons: string[] = [];
    let verified = 0;
    let statement = "";
    const subject = companyBrain({
      ...options,
      onAbstention: (reason) => reasons.push(reason),
      models: {
        ...models,
        async generate(_, passages) {
          return [{ statement, evidence: 1, quote: passages[0]!.text }];
        },
        async verify() {
          verified++;
          return [statement !== "unsupported"];
        },
      },
    });
    const question = "ما هي نتيجة البحث عن Alpha؟";
    for (const bad of [
      "Only in English",
      "هذه نتيجة الأrchitecture",
      "نتيجة الсجل",
      "ما هي نتيجة البحث عن Alpha",
      "من شارك؟",
    ]) {
      statement = bad;
      assert.deepEqual(await subject.ask(user, question), noAnswer);
    }
    statement = "هذه إجابة عربية";
    assert.deepEqual(await subject.ask(user, "What is Alpha?"), noAnswer);
    assert.equal(verified, 0);
    statement = "النتيجة هي Alpha.";
    const answer = await subject.ask(user, question);
    assert.equal(answer.status, "answered");
    assert.equal(answer.claims[0]!.statement, statement);
    assert.equal(answer.claims[0]!.citation.quote, "Alpha");
    statement = "unsupported";
    assert.deepEqual(await subject.ask(user, "What is Alpha?"), noAnswer);
    assert.equal(verified, 2);
    assert.deepEqual(reasons, [
      "wrong_language",
      "wrong_language",
      "wrong_language",
      "question_echo",
      "question_echo",
      "wrong_language",
      "unsupported",
    ]);
  });

  await t.test("check both original and normalised text before embedding", async () => {
    const received: string[] = [];
    const limited = companyBrain({
      ...options,
      allowText: async (_, text) => {
        received.push(text);
        return text !== "النص";
      },
      models: { ...models, embed: async () => assert.fail("blocked text reached the provider") },
    });
    assert.deepEqual(await limited.ask(user, "\u202bﺍﻟﻨﺺ\u202c"), noAnswer);
    assert.deepEqual(received, ["\u202bﺍﻟﻨﺺ\u202c", "النص"]);
  });

  await t.test("restrict a shared answer to the intersection of live readers", async () => {
    await brain.ask(group, "Beta");
    assert.deepEqual(seen.at(-1), ["Alpha"]);
    const before = calls;
    revoked = true;
    assert.deepEqual(await brain.ask(group, "Alpha"), noAnswer);
    revoked = false;
    assert.equal(calls, before);
  });

  await t.test("numbered sources are local to permitted results and still require live access and support", async () => {
    let id = "2", verdict = "supported", checks = 0;
    const adapter = workersAI("a".repeat(32), async () => "test-only", async (_, init) => {
      const { messages } = JSON.parse(String(init?.body));
      const input = JSON.parse(messages[1].content);
      if (input.claims) {
        checks++;
        assert.equal(input.claims[0].quote, "Alpha");
        if (checks === 2) revoked = true;
        return Response.json({ success: true, result: { response: { verdicts: [verdict] } } });
      }
      assert.deepEqual(input.sources, [{ id: "1", text: "Alpha" }]);
      return Response.json({ success: true, result: { response: { source_id: id, answer: "The result is Alpha." } } });
    });
    const subject = companyBrain({
      ...options, models: { ...models, generate: adapter.generate, verify: adapter.verify },
    });
    const ask = () => subject.ask(group, "What is the result?");
    assert.deepEqual(await ask(), noAnswer);
    assert.equal(checks, 0);
    id = "1";
    verdict = "unsupported";
    assert.deepEqual(await ask(), noAnswer);
    verdict = "supported";
    assert.deepEqual(await ask(), noAnswer);
    assert.equal(checks, 2);
    revoked = false;
    const result = await ask();
    assert.equal(result.status, "answered");
    assert.equal(result.claims[0]?.citation.quote, "Alpha");
  });

  await t.test("reject incomplete assignment or audience data before a model call", async () => {
    const subject = companyBrain({
      ...options,
      models: { ...models, embed: async () => assert.fail("invalid context reached the model") },
    });
    for (const request of [
      { ...user, assignmentRevision: " " },
      { ...user, assignmentRevision: undefined } as unknown as Request,
      { ...user, audience: [" "] },
      { ...user, audience: new Array<string>(1) },
    ]) {
      await assert.rejects(subject.ask(request, "Alpha?"), /Invalid question context/);
    }
  });

  await t.test(
    "removing a reader during retrieval cannot expose private evidence to generation",
    async () => {
      const input = { ...group, audience: [...group.audience] };
      const subject = companyBrain({
        ...options,
        models: {
          ...models,
          async embed(values, kind) {
            input.audience.pop();
            return models.embed(values, kind);
          },
          generate: async () => assert.fail("changed audience reached generation"),
        },
      });
      await assert.rejects(subject.ask(input, "Beta"), /Access denied/);
    },
  );

  await t.test("a private answer cannot follow a changed assignment into a group", async () => {
    for (const change of ["join", "actor", "assignment", "revision", "purpose"]) {
      const input = { ...user, audience: [...user.audience] };
      const subject = companyBrain({
        ...options,
        models: {
          ...models,
          async verify() {
            if (change === "join") input.audience.push("b");
            if (change === "actor") input.actor = "b";
            if (change === "assignment") input.assignment = "two";
            if (change === "revision") input.assignmentRevision = "r2";
            if (change === "purpose") input.purpose = "changed";
            return [true];
          },
        },
      });
      await assert.rejects(subject.ask(input, "Beta"), /Access denied/, change);
    }
  });

  await t.test("check the authoritative assignment revision before verification and disclosure", async () => {
    for (const stage of ["generate", "verify"]) {
      let revision = "r1";
      let reviews = 0;
      const subject = companyBrain({
        ...options,
        authorize: async (_, __, request) => {
          assert.ok(request && Object.isFrozen(request) && Object.isFrozen(request.audience));
          return request.assignmentRevision === revision;
        },
        models: {
          ...models,
          async generate(q, evidence) {
            if (stage === "generate") revision = "r2";
            return models.generate(q, evidence);
          },
          async verify() {
            reviews++;
            revision = "r2";
            return [true];
          },
        },
      });
      await assert.rejects(subject.ask(group, "Alpha?"), /Access denied/);
      assert.equal(reviews, stage === "generate" ? 0 : 1);
    }
  });

  await t.test("a fresh shared question after a join cannot reuse the private answer", async () => {
    let current = user;
    const subject = companyBrain({
      ...options,
      authorize: async (_, __, request) =>
        request?.assignment === current.assignment &&
        request.assignmentRevision === current.assignmentRevision &&
        request.actor === current.actor &&
        request.audience.length === current.audience.length &&
        request.audience.every((reader, i) => reader === current.audience[i]),
    });
    const first = await subject.ask(user, "Beta");
    assert.equal(first.status, "answered");
    assert.equal(first.claims[0]!.citation.quote, "Beta");

    current = { ...group, assignmentRevision: "r2" };
    const before = calls;
    await assert.rejects(subject.ask(user, "Beta"), /Access denied/);
    assert.equal(calls, before);
    const shared = await subject.ask(current, "Alpha");
    assert.deepEqual(seen.at(-1), ["Alpha"]);
    assert.equal(shared.status, "answered");
    assert.equal(shared.claims[0]!.citation.quote, "Alpha");
    assert.equal(shared.claims[0]!.citation.url, "https://example.org/a");
  });

  await t.test("use only final citation metadata shared by every reader", async () => {
    for (const mode of ["current", "different-title", "different-link", "revoked"]) {
      let checked = false;
      const subject = companyBrain({
        ...options,
        library: {
          ...library,
          async inspect(file, reader) {
            const link = await library.inspect(file, reader);
            if (!checked || !link) return link;
            if (reader === "b" && mode === "revoked") return null;
            return {
              title: reader === "b" && mode === "different-title" ? "restricted" : "current",
              url: reader === "b" && mode === "different-link" ? link.url : link.url + "/current",
            };
          },
        },
        models: {
          ...models,
          verify: async () => {
            checked = true;
            return [true];
          },
        },
      });
      const result = await subject.ask(group, "Alpha?");
      assert.ok(checked);
      if (mode !== "current") assert.deepEqual(result, noAnswer, mode);
      else {
        assert.equal(result.status, "answered");
        assert.equal(result.claims[0]!.citation.title, "current");
        assert.equal(result.claims[0]!.citation.url, "https://example.org/a/current");
      }
    }
  });

  await t.test("deny missing policy, forged citation, invented quote and mid-call revocation", async () => {
    await assert.rejects(companyBrain({ ...options, authorize: async () => false }).ask(user, "x"), /denied/);
    const unsupported = companyBrain({ ...options, models: { ...models, verify: async () => [false] } });
    assert.deepEqual(await unsupported.ask(user, "Alpha?"), noAnswer);
    for (const [evidence, quote] of [
      [7, "Alpha"],
      [1, "invented"],
    ] as const) {
      const invalid = companyBrain({
        ...options,
        models: { ...models, generate: async () => [{ statement: "claim", evidence, quote }] },
      });
      assert.deepEqual(await invalid.ask(user, "Alpha?"), noAnswer);
    }
    const race = companyBrain({
      ...options,
      models: {
        ...models,
        async generate(q, p) {
          revoked = true;
          return models.generate(q, p);
        },
      },
    });
    assert.deepEqual(await race.ask(user, "Alpha?"), noAnswer);
    revoked = false;
  });

  await t.test(
    "withhold a whole answer when one qualifier fails or source access changes during verification",
    async () => {
      const incomplete = companyBrain({
        ...options,
        models: {
          ...models,
          generate: async () => [
            { statement: "claim", evidence: 1, quote: "Alpha" },
            { statement: "unsupported qualification", evidence: 1, quote: "Alpha" },
          ],
          verify: async () => [true, false],
        },
      });
      assert.deepEqual(await incomplete.ask(user, "Alpha?"), noAnswer);
      const race = companyBrain({
        ...options,
        models: {
          ...models,
          verify: async () => {
            revoked = true;
            return [true];
          },
        },
      });
      assert.deepEqual(await race.ask(user, "Alpha?"), noAnswer);
      revoked = false;
    },
  );
  await t.test(
    "a timeout with default settings never discloses the draft or retries the provider",
    async () => {
      let attempts = 0;
      const subject = companyBrain({
        ...options,
        models: {
          ...models,
          async verify() {
            attempts++;
            throw new DOMException("Verification timed out", "TimeoutError");
          },
        },
      });
      await assert.rejects(subject.ask(user, "Alpha?"), { name: "TimeoutError" });
      assert.equal(attempts, 1);
    },
  );

  await t.test(
    "a transient verifier failure gets only one authorised retry with fresh access and budget",
    async () => {
      let attempts = 0;
      let grants = 0;
      let inspections = 0;
      const subject = companyBrain({
        ...options,
        retryVerification: true,
        library: {
          ...library,
          async inspect(file, reader) {
            if (attempts) inspections++;
            return library.inspect(file, reader);
          },
        },
        authorize: async (_, action) => {
          if (action === "generate") grants++;
          return true;
        },
        models: {
          ...models,
          async verify() {
            if (++attempts === 1) throw new VerificationUnavailable();
            assert.ok(inspections > 0);
            assert.equal(grants, 4);
            return [true];
          },
        },
      });
      assert.equal((await subject.ask(group, "Alpha?")).status, "answered");
      assert.equal(attempts, 2);
    },
  );

  await t.test("refuse a second provider call after access changes or an explicit rejection", async () => {
    for (const failure of ["off", "denied", "revoked", "revised", "screened", "budget", "repeated"]) {
      let attempts = 0;
      const subject = companyBrain({
        ...options,
        retryVerification: failure !== "off",
        library: {
          ...library,
          async inspect(file, reader) {
            if (attempts && failure === "revoked" && reader === "b") return null;
            if (attempts && failure === "revised")
              return library.inspect({ ...file, etag: "changed" }, reader);
            return library.inspect(file, reader);
          },
        },
        allowText: async (_, __, kind) => !(attempts && failure === "screened" && kind === "page"),
        authorize: async (_, action) => !(attempts && failure === "budget" && action === "generate"),
        models: {
          ...models,
          async verify() {
            attempts++;
            if (failure === "denied") return [false];
            throw new VerificationUnavailable();
          },
        },
      });
      const result = subject.ask(group, "Alpha?");
      if (failure === "off" || failure === "repeated") await assert.rejects(result, VerificationUnavailable);
      else if (failure === "budget") await assert.rejects(result, /Access denied/);
      else assert.deepEqual(await result, noAnswer);
      assert.equal(attempts, failure === "repeated" ? 2 : 1);
    }
  });

  await t.test(
    "recover one interrupted draft without repeating retrieval or accepting a stale answer",
    async () => {
      for (const mode of ["allowed", "off", "access", "blocked", "repeat", "refusal"]) {
        let drafts = 0,
          queries = 0,
          reviews = 0,
          grants = 0;
        const subject = companyBrain({
          ...options,
          retryGeneration: mode !== "off",
          retryVerification: true,
          authorize: async (_, action) => {
            if (action === "generate") grants++;
            return true;
          },
          library: {
            ...library,
            async inspect(file, reader) {
              if (drafts && mode === "access" && reader === "b") return null;
              return library.inspect(file, reader);
            },
          },
          allowText: async (_, __, kind) => !(mode === "blocked" && drafts && kind === "question"),
          models: {
            ...models,
            async embed(input, kind) {
              queries++;
              return models.embed(input, kind);
            },
            async generate(q, passages) {
              drafts++;
              if (mode === "refusal") return [];
              if (drafts === 1 || mode === "repeat") throw new GenerationUnavailable();
              return models.generate(q, passages);
            },
            async verify(q, claims) {
              reviews++;
              return models.verify(q, claims);
            },
          },
        });
        const result = subject.ask(group, "Alpha?");
        if (mode === "off" || mode === "repeat") await assert.rejects(result, GenerationUnavailable);
        else if (mode === "allowed") {
          assert.equal((await result).status, "answered");
          assert.equal(grants, 4);
        } else assert.deepEqual(await result, noAnswer);
        assert.equal(queries, 1);
        assert.equal(reviews, mode === "allowed" ? 1 : 0);
        assert.equal(drafts, ["allowed", "repeat"].includes(mode) ? 2 : 1);
      }
    },
  );

  await t.test("isolate identical drive and item IDs across organisations and embedding spaces", async () => {
    const other = companyBrain({ ...options, library: { ...library, tenant: "second" } });
    await other.connect();
    assert.deepEqual(await other.ask(user, "Alpha?"), noAnswer);
    await other.disconnect();
    assert.equal((await brain.ask(user, "Alpha?")).status, "answered");
    await assert.rejects(
      companyBrain({ ...options, models: { ...models, space: "changed" } }).ask(user, "x"),
      /Reindex/,
    );
  });

  await t.test("no duplicate indexing, stale replies, or unapproved text after updates", async () => {
    await brain.syncPage();
    assert.equal(await brain.indexNext(), "idle");
    version = "v2";
    assert.deepEqual(await brain.ask(user, "Alpha?"), noAnswer);
    await brain.syncPage();
    assert.deepEqual(await brain.ask(user, "Alpha?"), noAnswer);
    const blocked = companyBrain({ ...options, allowText: async () => false });
    assert.equal(await blocked.indexNext(), "unreadable");
    assert.equal(await brain.indexNext(), "indexed");
    const removed = companyBrain({
      ...options,
      library: {
        ...library,
        changes: async () => ({ changes: [{ item: "b", deleted: true }], cursor: "deleted", more: false }),
      },
    });
    await removed.syncPage();
    assert.deepEqual(await brain.ask(user, "Beta"), noAnswer);
  });

  await t.test("expired cursor clears old records. Disconnect invalidates in-flight work", async () => {
    expired = true;
    assert.equal((await brain.syncPage()).reset, true);
    expired = false;
    assert.equal(await brain.indexNext(), "idle");
    await brain.syncPage();
    const race = companyBrain({
      ...options,
      models: {
        ...models,
        async embed(values, kind) {
          await brain.disconnect();
          await brain.connect();
          return models.embed(values, kind);
        },
      },
    });
    assert.equal(await race.indexNext(), "stale");
    assert.deepEqual(await brain.ask(user, "Alpha"), noAnswer);
    await brain.disconnect();
    await assert.rejects(brain.syncPage(), /disconnected/);
  });
});
