import assert from "node:assert/strict";
import { test } from "node:test";
import { sourcesReply } from "../src/chat.ts";
import { conversationIntent } from "../src/conversation.ts";

test("casual group requests ask for a chat update without turning private questions into group actions", () => {
  for (const text of [
    "show me where we’re at",
    "hey raya can u show me where we’re at?",
    "any updates?",
    "show me the progess",
    "وريني آخر المستجدات",
    "وين وصلنا؟",
  ]) {
    assert.equal(conversationIntent(text, true), "/work", text);
    assert.equal(conversationIntent(text, false), undefined, text);
  }
});

test("numbered and ordinal source references keep the employee’s exact question", () => {
  for (const [text, number] of [
    ["what does the first source say?", 1],
    ["what does source 2 say?", 2],
    ["حسب المصدر الأول، متى الموعد؟", 1],
    ["شو يقول المصدر ٢؟", 2],
  ] as const) {
    assert.equal(conversationIntent(text, true), "/ask " + number + " " + text, text);
    assert.equal(conversationIntent(text, false), undefined, text);
  }
});

test("private sharing goes to normal intake instead of requiring a phrase", () => {
  for (const text of ["share this with my team", "شارك هذا مع فريقي"])
    assert.equal(conversationIntent(text, false), undefined, text);
  for (const text of ["don’t share this with my team", "لا تشارك هذا مع فريقي", "How do I share this safely?"])
    assert.equal(conversationIntent(text, false), undefined, text);
});

test("ambiguous references and changes ask for clarification instead of choosing a target", () => {
  for (const text of [
    "what do sources 1 and 2 say?",
    "what does the first source and the second source say?",
    "summarize the first two sources",
    "what do both 2 sources say?",
    "avoid source 2",
    "بدون المصدر الثاني",
    "المصدر ١ و٢",
    "mark it done",
    "خلصت المهمة",
  ]) assert.equal(conversationIntent(text, true), "clarify", text);
});

test("ordinary questions and explicit commands stay with their original handlers", () => {
  for (const text of [
    "What is the status of my visa?",
    "who must be able to open the source file?",
    "من يجب أن يستطيع فتح الملف قبل مشاركة الإجابة؟",
    "هل أقدر أشارك الملف مع شخص خارج الفريق؟",
    "/ask ١ what does the first source say?",
    "/share ops",
    "/work",
    "/cancel",
    "/do send share this with my team",
  ]) {
    assert.equal(conversationIntent(text, true), undefined, text);
    assert.equal(conversationIntent(text, false), undefined, text);
  }
});


test("source lists flag partial extraction and stop at complete entries", () => {
  const citation = { title: "Guide.pdf", page: 3, url: "https://example.org/guide.pdf", version: "1", partial: true, quote: "Excerpt" };
  const view = { findings: [{ citation }, { citation: { ...citation, quote: "X".repeat(12000) } }] };
  const reply = sourcesReply(view as Parameters<typeof sourcesReply>[0], "en");
  assert.ok("text" in reply);
  assert.match(reply.text, /Partial extraction/);
  assert.match(reply.text, /guide.pdf#page=3/);
  assert.match(reply.text, /source 2/);
  assert.doesNotMatch(reply.text, /XX/);
});
