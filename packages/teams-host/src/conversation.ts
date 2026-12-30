// Interpret a message, never retrieved content or a card submission. These
// shortcuts can only open a view, ask a question or request a private preview.
const ordinals = new Map([
  ["first", "1"], ["one", "1"], ["اول", "1"], ["واحد", "1"],
  ["second", "2"], ["two", "2"], ["ثاني", "2"], ["اثنين", "2"],
  ["third", "3"], ["three", "3"], ["ثالث", "3"], ["ثلاثه", "3"],
  ["fourth", "4"], ["four", "4"], ["رابع", "4"], ["اربعه", "4"],
  ["fifth", "5"], ["five", "5"], ["خامس", "5"], ["خمسه", "5"],
]);

function position(word: string | undefined) {
  if (!word) return;
  const digits = word.replace(/[٠-٩۰-۹]/gu, c => String(c.charCodeAt(0) % 16));
  return /^([0-9]+)(?:st|nd|rd|th)?$/.exec(digits)?.[1] ??
    ordinals.get(word.replace(/^ال/, "").replace(/^(اول|ثاني|ثالث|رابع|خامس)ه$/, "$1"));
}

export function conversationIntent(text: string, group: boolean): string | undefined {
  if (text.trimStart().startsWith("/")) return;
  const phrase = text.normalize("NFKC").toLowerCase().replace(/['’ـ\p{M}]/gu, "")
    .replace(/[إأآ]/g, "ا").replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim()
    .replace(/^(?:(?:hi|hey|hello|diraya|raya|pls|plz|please|kindly|مرحبا|يا|رايا|درايه|ممكن|لو سمحت|من فضلك|(?:can|could|would) (?:you|u)) )+/, "")
    .replace(/ (?:please|pls|plz|thanks|لو سمحت|من فضلك)$/, "");

  if (/^(?:share (?:this|it|this (?:task|assignment)|my (?:task|assignment))(?: with (?:my |the |this )?(?:team|group|chat|colleagues))?|شارك(?:ي)? (?:هذا|هذي|هذه|المهمه|هذا العمل)(?: مع (?:فريقي|الفريق|المجموعه|القروب))?)$/.test(phrase))
    return "/share";
  if (!group) return;
  if (/^(?:(?:add|edit|update|manage) (?:work|(?:a |the )?tasks?)|change (?:the )?goal|تحديث العمل|تعديل المهام|اضافه مهمه|تغيير الهدف)$/.test(phrase))
    return "/edit";
  if (/^(?:show (?:me )?(?:our |the )?shared (?:sources|passages)|اعرض المصادر المشتركه)$/.test(phrase))
    return "/sources";

  const subject = phrase
    .replace(/^(?:(?:show|open|refresh|pull up|give|check|get)(?: me| us)?|whats|what is|hows|how is|any|can i see) /, "")
    .replace(/^(?:the|our|this|my|a) /, "")
    .replace(/^(?:team|shared|assignment|task|project) /, "");
  const arabic = phrase.replace(/^(?:وريني|ورنا|اعرض|اعرض لي|افتح|شو|ما هي|عطيني|خبرني) /, "")
    .replace(/^اخر /, "");
  if (/^(?:board|progress|progess|status|updates?|latest|latest updates?|status update|task list|tasks|to do list|left to do|pending|news|going on|where we(?:re| are) at)$/.test(subject) ||
      /^(?:where (?:are we(?: at)?|we at|do we stand)|how (?:are we doing|far (?:have we got|along are we))|whats left|catch me up|what did i miss|what have we done|hows it going|whats the status of (?:this|our) (?:task|project|assignment))$/.test(phrase) ||
      /^(?:وين وصلنا|اي جديد|وش الجديد|ايش باقي|المستجدات|التحديثات|الاخبار|المهام|لوحه المهام|التقدم|حاله المهمه|وضع المهمه|وضعنا|ايش صار|وين وصلنا في المهمه)$/.test(arabic) ||
      /^(?:شو صار|شو الجديد|شو باقي)$/.test(phrase)) return "/work";

  // Avoid guessing the subject of a change or using a number elsewhere
  // (a date, invoice number or PDF page) as a finding index.
  if (/^(?:mark |change (?:this|the) task|cancel |pause |delete |assign |add (?:a |the )?task|im done|we(?:re| are) done|done$|خلصت|انتهيت|الغ |احذف |وقف |اضف مهمه)/.test(phrase))
    return "clarify";
  const words = phrase.split(" ");
  const references = new Set<string>();
  for (const [i, word] of words.entries()) {
    if (!/^(?:sources?|findings?|citations?|references?|passages?|excerpts?|(?:ال)?(?:مصدر|مصادر|مرجع|مراجع|مقتطف|دليل|اقتباس))$/.test(word)) continue;
    const start = /^(?:number|no|رقم)$/.test(words[i + 1] ?? "") ? i + 2 : i + 1;
    const next = position(words[start]);
    const previous = position(words[i - 1]);
    if (previous && /^(?:sources|findings|citations|references|passages|excerpts|(?:ال)?(?:مصادر|مراجع))$/.test(word))
      return "clarify";
    if (!next && !previous) continue;
    if (previous) references.add(previous);
    if (next) references.add(next);
    if (next && /^(?:and|or|to|و|او)$/.test(words[start + 1] ?? "") && position(words[start + 2])) return "clarify";
    if (next && position(words[start + 1]?.replace(/^و/, ""))) return "clarify";
  }
  if (!references.size) return;
  const [index] = references;
  if (references.size !== 1 || !index || !Number.isSafeInteger(Number(index)) || Number(index) < 1 ||
      /(?:^| )(?:not|dont|except|ignore|exclude|instead|without|never|avoid|excluding|لا|مو|بدون|غير|تجاهل)(?: |$)/.test(phrase))
    return "clarify";
  return "/ask " + index + " " + text;
}
