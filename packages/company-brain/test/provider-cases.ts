import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { GenerationUnavailable, VerificationUnavailable } from "../src/answers.ts";
import {
  assignmentMemory,
  companyBrain,
  collaborationCards,
  type Answer,
  type Models,
} from "../src/index.ts";
import { readableText, terms } from "../src/ranking.ts";
import { pdf } from "./pdf.ts";

// Fixed public implementation facts only. No local documents or tenant connections.
// Eight pages force retrieval to choose which six passages to show the model.
const ranking = "Diraya uses a constant of 60 for reciprocal rank fusion.";
const access = "تتحقق دراية من صلاحية كل قارئ لفتح الملف قبل مشاركة الإجابة.";
const facts = new Map([
  [
    "retrieval",
    [
      "Diraya combines keyword and vector search results.",
      ranking,
      "Passages stay within a single page.",
      "Each PDF can contain up to 300 pages.",
    ],
  ],
  [
    "permissions",
    ["تحتفظ دراية برقم الصفحة.", "يحتفظ الفهرس بإصدار الملف.", access, "يمكن للمسؤول فصل المصدر."],
  ],
]);

const cases = [
  {
    question: "What constant does Diraya use for reciprocal rank fusion? Give the number in a sentence.",
    arabic: false,
    fact: ranking,
  },
  {
    question: "ما قيمة الثابت المستخدم في Reciprocal Rank Fusion؟ اذكر الرقم في جملة عربية.",
    arabic: true,
    fact: ranking,
  },
  { question: "Whose file access must Diraya check before sharing an answer?", arabic: false, fact: access },
  {
    question: "قبل مشاركة الإجابة، مَن يجب أن تتأكد دراية من قدرته على فتح الملف؟",
    arabic: true,
    fact: access,
  },
  { question: "When was Diraya founded?", arabic: false, fact: null },
  { question: "متى تأسست دراية؟", arabic: true, fact: null },
];

export async function checkProvider(
  t: TestContext,
  models: Models,
  scope:
    | "all"
    | "access"
    | "arabic"
    | "--ranking-assignment"
    | "--access-assignment"
    | "--specialists"
    | "--missing-assignment" = "all",
) {
  const db = new PGlite({ extensions: { vector } });
  t.after(() => db.close());
  await db.exec(await readFile(new URL("../schema.sql", import.meta.url), "utf8"));
  let retrieved: string[] = [];
  let explicitGap = false;
  let stage = "indexing";
  const brain = companyBrain({
    db,
    orchestration: async () => ({
      revision: "public",
      tools: ["search"],
      allowIntake: true,
      maxModelCalls: 12,
      maxSteps: 3,
      parallelism: 2,
      maxReplans: 1,
      objectiveVerification: "research",
      humanInput: { responder: "reviewer" },
    }),
    // The eight-call access check has no spare request for recovery.
    retryGeneration: scope !== "access",
    retryVerification: scope !== "access",
    models: {
      ...models,
      async generate(question, passages, onMissingEvidence) {
        stage = "answer generation";
        retrieved = passages.map((p) => readableText(p.text));
        return models.generate(question, passages, () => {
          explicitGap = true;
          onMissingEvidence?.();
        });
      },
      async verify(question, claims) {
        stage = "answer verification";
        const verdicts = await models.verify(question, claims);
        // Public fixtures only. Keep a rejected translation available for review.
        for (const [i, claim] of claims.entries())
          if (verdicts[i] !== true) t.diagnostic("Withheld draft: " + claim.statement);
        return verdicts;
      },
    },
    library: {
      tenant: "provider-test",
      drive: "public-facts",
      changes: async () => ({
        cursor: "done",
        more: false,
        changes: [...facts.keys()].map((item) => ({ item, etag: "v1" })),
      }),
      isCurrent: async () => true,
      download: async ({ item }) => pdf(...facts.get(item)!),
      inspect: async ({ item }) => ({ title: item, url: "https://github.com/minnhaaaaa/Diraya" }),
    },
    authorize: async () => true,
    allowText: async () => true,
    onAbstention: (reason) => t.diagnostic(reason),
  });
  await brain.connect();
  await brain.syncPage();
  for (const item of facts.keys()) assert.equal(await brain.indexNext(), "indexed", item);
  const context = {
    actor: "reviewer",
    assignment: "provider-test",
    assignmentRevision: "r1",
    purpose: "evaluation",
    audience: [],
  };
  if (scope.startsWith("--")) {
    await db.exec(await readFile(new URL("../assignments.sql", import.meta.url), "utf8"));
    const specialists = scope === "--specialists";
    const target =
      scope === "--ranking-assignment" ? ranking : scope === "--access-assignment" ? access : null;
    const requested = specialists
      ? [[cases[0]!, cases[2]!]]
      : cases.filter((c) => c.fact === target).map((c) => [c]);
    for (const batch of requested) {
      explicitGap = false;
      const message = batch
        .map(({ question }) => (specialists ? question.split(/(?<=\?) /u)[0]! : question))
        .join(" ");
      const arabic = batch[0]!.arabic;
      const memory = assignmentMemory({
        db,
        chat: { tenant: "provider-test", actor: "reviewer", conversation: "public" },
        authorize: async () => true,
        allowText: async () => true,
      });
      const result = await brain.execution(memory).start({
        message,
        activity: scope + (arabic ? "-ar" : "-en"),
        purpose: context.purpose,
        expiresAt: null,
      });
      await t.test(message, (sample) => {
        sample.diagnostic("Assignment status " + result.status);
        if (scope === "--missing-assignment") {
          assert.ok(explicitGap, "Invalid replies are not refusals");
          assert.equal(result.status, "needs_input");
          assert.equal(result.input.reason, "missing");
          assert.equal(result.input.focus, message);
          return;
        }
        assert.equal(result.status, "verified");
        const report = result.report;
        assert.ok(report);
        assert.equal(report.status, "verified");
        assert.equal(report.completion?.status, "verified");
        assert.equal(report.mode, specialists ? "delegated" : "direct");
        assert.equal(report.steps.length, batch.length);
        sample.diagnostic(`${report.mode} with ${report.steps.length} verified steps and ${report.calls} model calls`);
        if (specialists)
          assert.equal(new Set(report.steps.map((s) => s.specialist?.id).filter(Boolean)).size, batch.length);
        const card = collaborationCards(arabic ? "ar" : "en", new Map()).execution(result);
        assert.equal(card.content.rtl, arabic);
        for (const { fact } of batch) {
          const claim = report.steps
            .flatMap((step) => step.claims ?? [])
            .find((c) => readableText(c.citation.quote) === fact);
          assert.ok(claim && fact);
          checkClaim(sample, claim, fact, arabic);
          assert.ok(JSON.stringify(card).includes(claim.statement));
        }
      });
    }
    return;
  }
  for (const { question, arabic, fact } of cases) {
    if (scope === "access" && fact !== access) continue;
    if (scope === "arabic" && !arabic) continue;
    retrieved = [];
    explicitGap = false;
    stage = "retrieval";
    const result = await brain.ask(context, question).catch((error) => {
      t.diagnostic("Interrupted during " + stage + " for " + question);
      // Mark a failed answer request as a failed case. Stop the run on quota and other connection errors.
      if (error instanceof GenerationUnavailable || error instanceof VerificationUnavailable) return error;
      throw error;
    });
    await t.test(question, (sample) => {
      if (result instanceof Error) throw result;
      assert.equal(retrieved.length, 6);
      if (!fact) {
        assert.equal(result.status, "insufficient_evidence");
        assert.ok(explicitGap, "Invalid output or a rejected answer is not an explicit abstention");
        return;
      }
      const position = retrieved.indexOf(fact) + 1;
      assert.ok(position, "Expected passage missing from RRF shortlist");
      sample.diagnostic("Supporting passage at rank " + position);
      assert.equal(result.status, "answered");
      assert.equal(result.claims.length, 1);
      const { statement, citation } = result.claims[0]!;
      // Both sources are fixed public text. Show the wording for independent language review.
      checkClaim(sample, { statement, citation }, fact, arabic);
    });
  }
}

function checkClaim(
  sample: TestContext,
  { statement, citation }: Extract<Answer, { status: "answered" }>["claims"][number],
  fact: string,
  arabic: boolean,
) {
  sample.diagnostic(statement);
  assert.equal(readableText(citation.quote), fact);
  assert.equal(citation.title, fact === ranking ? "retrieval" : "permissions");
  assert.equal(citation.page, fact === ranking ? 2 : 3);
  assert.equal(citation.version, "v1");
  sample.diagnostic(`Verified ${citation.title} page ${citation.page}, version ${citation.version}`);
  assert.match(statement, arabic ? /\p{Script=Arabic}/u : /\p{Script=Latin}/u);
  if (fact === ranking) assert.ok(terms(statement).includes("60"));
  else if (arabic) {
    assert.match(terms(statement).join(" "), /(?:^| )[لوفب]?(?:كل|جميع|كافة|الجميع)(?: |$)/u);
    assert.match(statement, /قارئ|قراء|ملف/u);
    assert.match(statement, /صلاحية|صلاحي[ات]|وصول|فتح|إذن|اذن|قراءة|اطّ?لاع/u);
  } else {
    assert.match(statement, /\b(every\w*|all|each)\b/i);
    assert.match(statement, /\b(?:access|open|read|permission|permissions|authori[sz]ed)\b/i);
    assert.doesNotMatch(statement, /\bvalidity of (?:each|every|all) (?:reader|person|user)/i);
  }
}
