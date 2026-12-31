import { test } from "node:test";
import assert from "node:assert/strict";
import {
  keywords,
  answerLanguage,
  answerProblem,
  readableText,
  chunkPages,
  contextOrder,
  reciprocalRankFusion,
  terms,
  validateVectors,
} from "../src/ranking.ts";
import { openAI } from "../src/openai.ts";

test("RRF gives a chunk common to both lists two independent votes, starting at rank 1", () => {
  const r = reciprocalRankFusion([
    ["z", "z", "both"],
    ["a", "both"],
  ]);
  assert.deepEqual(r, [
    { id: "both", score: 2 / 62 },
    { id: "a", score: 1 / 61 },
    { id: "z", score: 1 / 61 },
  ]);
  assert.deepEqual(reciprocalRankFusion([[], ["one"]]), [{ id: "one", score: 1 / 61 }]);
  assert.deepEqual(reciprocalRankFusion([[], []]), []);
  assert.deepEqual(
    reciprocalRankFusion([["z"], ["a"]], 60, "input").map((hit) => hit.id),
    ["z", "a"],
  );
});

test("put distinct pages first without losing a hit or merging documents with the same page number", () => {
  const hits = [
    { revision: "a", page: 1, id: 1 },
    { revision: "a", page: 1, id: 2 },
    { revision: "b", page: 1, id: 3 },
    { revision: "a", page: 2, id: 4 },
    { revision: "a", page: 2, id: 5 },
  ];
  assert.deepEqual(
    contextOrder(hits).map((h) => h.id),
    [1, 3, 4, 2, 5],
  );
});

test("normalisation is bilingual and chunk overlap never changes page attribution", () => {
  assert.deepEqual(terms("الإِجـازة ١٢٣ ID-4"), ["الاجازة", "123", "id", "4"]);
  const chunks = chunkPages(["", "تعليمات", "chunk ".repeat(700)]);
  assert.deepEqual(chunks[0], { page: 2, text: "تعليمات" });
  assert.ok(chunks.length > 3);
  assert.ok(chunks.slice(1).every((c) => c.page === 3 && c.text.length <= 1200));
});

test("keep the explanation with its heading, avoid mixing long paragraphs, and preserve Unicode", () => {
  const intro = "Context. ".repeat(50).trim();
  const method = "Retrieval\n\n" + "Rank by relevance. ".repeat(25) + "\n\nCombine the lists.";
  const pages = chunkPages([intro + "\n\n" + method, "ب".repeat(899) + "💡" + "ع".repeat(200)]);
  assert.deepEqual(
    pages.filter((p) => p.page === 1).map((p) => p.text),
    [intro, method.replace(/\s+/gu, " ")],
  );
  assert.equal(
    pages
      .filter((p) => p.page === 2)
      .map((p) => p.text)
      .join(""),
    "ب".repeat(899) + "💡" + "ع".repeat(200),
  );
  assert.ok(pages.every((p) => p.text.length <= 900 && Buffer.from(p.text).toString() === p.text));
});

test("Arabic PDF presentation forms and mixed-language questions", () => {
  assert.equal(readableText("\u202bﺍﻟﻨﺺ\u202c ٣ x²"), "النص ٣ x²");
  assert.deepEqual(keywords("وَالْمُسْتَنَدَات"), ["والمستندات", "مستندات"]);
  assert.equal(answerLanguage("ما هو RRF في ٢٠٢٦؟"), "Arabic");
  assert.equal(answerLanguage("How does البحث work?"), "English");
  const mixed = "ما هو Microsoft Teams Copilot؟";
  assert.equal(answerLanguage(mixed), "Arabic");
  assert.equal(answerLanguage("متى يبدأ Microsoft Teams Town Hall؟"), "Arabic");
  assert.equal(answerProblem(mixed, "هذه إجابة بالعربية.", "source"), undefined);
  assert.equal(answerProblem(mixed, "This is an English answer.", "source"), "wrong_language");
  assert.equal(answerLanguage("Explain «دليل الوصول إلى المستندات»"), "English");
});

test("the language of a question and its answer survives copied titles and lists of names", () => {
  const title = "Design and Operations Quarterly Review";
  const question = "شو وقت " + title;
  const quote = title + "\nScheduled (UTC) 2026-12-31T08:05:00.000Z to 2026-12-31T08:13:00.000Z.";
  const statement = "موعد «" + title + "» الساعة ٠٨:٠٥ بالتوقيت العالمي UTC.";
  assert.equal(answerLanguage(question), "Arabic");
  assert.equal(answerLanguage("Alex, " + question), "Arabic");
  assert.equal(answerLanguage("@Alex " + question), "Arabic");
  assert.equal(answerLanguage("مريم، when was it"), "English");
  assert.equal(answerLanguage("“" + title + "” بأي ساعة بدأ"), "Arabic");
  assert.equal(answerLanguage(title + " بأي ساعة بدأ؟"), "Arabic");
  assert.equal(answerLanguage("«اجتماع لجنة تنسيق العمليات» when was it"), "English");
  assert.equal(answerProblem(question, statement, quote), undefined);
  assert.equal(answerProblem(question, "It starts at 08:05 UTC.", quote), "wrong_language");
  const names = "Sam Ali, Lee Collins, Alex Roy";
  const attendance = "Recorded attendees " + names + ".";
  assert.equal(answerProblem("مين حضر " + title, "حضر الاجتماع " + names.replaceAll(",", "،") + ".", attendance), undefined);
  assert.equal(answerProblem("مين حضر", "حضر Sam Ali.", "Recorded attendees Sam Alim."), "wrong_language");
  assert.equal(answerProblem("مين حضر " + title, "حضر الاجتماع " + names + ".", "No names."), "wrong_language");
  assert.equal(answerProblem("مين حضر " + title, names, attendance), "wrong_language");
  assert.equal(answerProblem("مين حضر " + title, "«اجتماع لجنة تنسيق العمليات» was cancelled.", attendance), "wrong_language");
  assert.equal(answerProblem("Who attended?", "Attendees included زين خليل، عادل يوسف، رنا خالد.",
    "Recorded attendees زين خليل, عادل يوسف, رنا خالد."), undefined);
});

test("a verified answer must preserve explicit scope across languages", () => {
  const question = "قبل مشاركة الإجابة، مَن يجب أن تتأكد دراية من قدرته على فتح الملف؟";
  const quote = "تتحقق دراية من صلاحية كل قارئ لفتح الملف قبل مشاركة الإجابة.";
  const incomplete =
    "تقوم دراية بالتأكد من أن القارئ لديه الصلاحية اللازمة لفتح الملف والاطلاع عليه قبل أن تشارك معه أي إجابة.";
  assert.equal(answerProblem(question, incomplete, quote), "unsupported");
  assert.equal(answerProblem(question, "تتحقق دراية من صلاحية جميع القراء.", quote), undefined);
  assert.equal(
    answerProblem("Whose access is checked?", "The reader's access is checked.", quote),
    "unsupported",
  );
  assert.equal(
    answerProblem("Whose access is checked?", "Each reader's access is checked.", quote),
    undefined,
  );
  assert.equal(
    answerProblem("من يراجع الطلب؟", "يراجعه الموظف.", "Every employee reviews the request."),
    "unsupported",
  );
  assert.equal(
    answerProblem("Who reviews it?", "The author.", "The author reviews it. Every file is versioned."),
    undefined,
  );
  assert.equal(
    answerProblem("When is the review?", "On Monday.", "Every reviewer meets on Monday."),
    undefined,
  );
});

test("reject missing, invalid, zero and wrong-dimension embeddings", () => {
  for (const v of [[], [[0, 0]], [[NaN, 1]], [[1]], [[Infinity, 1]]]) {
    assert.throws(() => validateVectors(v, 2, 1));
  }
});

test("OpenAI adapter restores embedding order, requests structured evidence, handles refusals", async () => {
  const model = openAI(
    async () => "test-only",
    "selected-model",
    async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if (String(url).endsWith("embeddings")) {
        return Response.json({
          data: [
            { index: 1, embedding: [2] },
            { index: 0, embedding: [1] },
          ],
        });
      }
      assert.equal(body.store, false);
      assert.equal(body.text.format.strict, true);
      assert.deepEqual(JSON.parse(body.input).sources, ["source"]);
      return Response.json({
        status: "completed",
        output: [{ type: "message", content: [{ type: "refusal" }] }],
      });
    },
  );
  assert.deepEqual(await model.embed(["a", "b"], "passage"), [[1], [2]]);
  assert.deepEqual(await model.generate("?", [{ id: 1, text: "source" }]), []);
});

test("ground the answer in one original paragraph and reject ambiguous or fabricated evidence", async () => {
  let evidence: unknown = "ranking methods";
  const adapter = openAI(
    async () => "test-only",
    "selected-model",
    async (_, init) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model, "selected-model");
      assert.equal(body.store, false);
      return Response.json({
        status: "completed",
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({ evidence, answer: "A grounded response." }),
              },
            ],
          },
        ],
      });
    },
  );
  const passages = [
    { id: 4, text: "Retrieval. Search by keyword." },
    { id: 7, text: "Retrieval. Ranking methods. Combine the ordered results." },
  ];
  assert.deepEqual(await adapter.generate("How is retrieval combined?", passages), [
    { statement: "A grounded response.", evidence: 7, quote: passages[1]!.text },
  ]);
  for (evidence of ["Retrieval.", "Invented", "  ", "●", null, 7]) {
    assert.deepEqual(await adapter.generate("How is retrieval combined?", passages), []);
  }
});

test("the OpenAI adapter preserves the Arabic source and accepts only explicit support", async () => {
  const raw = "\u202bﺍﻟﻨﺺ\u202c باللغة العربية.";
  const text = "النص باللغة العربية.";
  let verdict: unknown = "supported";
  const model = openAI(
    async () => "test-only",
    "selected-model",
    async (_, init) => {
      const body = JSON.parse(String(init?.body));
      const input = JSON.parse(body.input);
      const verify = body.text.format.name === "check_evidence";
      if (verify) assert.equal(input.claims[0].quote, text);
      else {
        assert.deepEqual(input.sources, [text]);
        assert.equal(input.language, "Arabic");
      }
      const output = verify ? { verdicts: [verdict] } : { evidence: "النص باللغة العربية", answer: text };
      return Response.json({
        status: "completed",
        output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(output) }] }],
      });
    },
  );
  const question = "ما لغة النص؟";
  const claims = await model.generate(question, [{ id: 5, text: raw }]);
  assert.deepEqual(claims, [{ statement: text, evidence: 5, quote: raw }]);
  assert.deepEqual(await model.verify(question, claims), [true]);
  for (verdict of ["unsupported", "incorrect_language", "irrelevant", undefined, true]) {
    assert.deepEqual(await model.verify(question, claims), [false]);
  }
});

test("without an approved provider key no request leaves the server", async () => {
  const model = openAI(
    async () => "",
    "approved",
    async () => assert.fail("unexpected provider call"),
  );
  await assert.rejects(model.embed(["question"], "query"), /connection unavailable/);
});

test("background worker follows all delta pages, drains work and respects cancellation", async () => {
  const { runWorker } = await import("../src/worker.ts");
  const controller = new AbortController();
  const calls: string[] = [];
  let pages = 0;
  await runWorker(
    {
      async syncPage() {
        calls.push("delta");
        return { more: ++pages < 2, reset: false };
      },
      async indexNext() {
        controller.abort();
        return "indexed";
      },
    },
    controller.signal,
    10000,
    (event) => calls.push(event),
  );
  assert.deepEqual(calls, ["delta", "delta", "reconciled", "indexed"]);
});
