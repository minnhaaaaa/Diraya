import type { Lookup } from "./intake.ts";
import { keywords } from "./ranking.ts";

// Never interpret a provider's folder path or query operators as mailbox
// scope. The only selector comes from the validated private interpretation.
export type MailFolder = NonNullable<Lookup["mailFolder"]>;
export function mailboxPath(folder: string) {
  if (!folder) return "/me/messages";
  if (folder === "sent") return "/me/mailFolders/sentitems/messages";
  if (folder === "inbox") return "/me/mailFolders/inbox/messages";
  throw new Error("Unknown mail scope");
}

export type Envelope = { id: string; subject?: string; participants?: string; preview?: string };
export const mailWindow = 30;
export const mailShortlist = 6;
export type RecentRanker = (rows: Envelope[]) => Promise<string[]>;

// Only metadata is used for selection. Full messages must still be loaded
// under the same employee and version, and only their bodies can be quoted.
export async function rankRecentMail(rows: Envelope[], allowed: (text: string) => Promise<boolean>,
  rank: (texts: string[]) => Promise<number[]>) {
  if (rows.length > mailWindow) throw new Error("Mail search exceeded its limit");
  const unique = new Map<string, string>();
  for (const { id, subject, preview } of rows) {
    const text = [subject, preview].filter(Boolean).join("\n").trim();
    if (!unique.has(id) && (!text || await allowed(text))) unique.set(id, text);
  }
  if (unique.size <= mailShortlist) return [...unique.keys()];
  const texts = [...unique.values()].filter(Boolean);
  const scores = texts.length ? await rank(texts) : [];
  let i = 0;
  return [...unique].map(([id, text]) => ({ id, score: text ? scores[i++]! : -Infinity }))
    .sort((a,b) => b.score - a.score).slice(0, mailShortlist).map(({id}) => id);
}

// Rank only inside the employee's authorised search. Metadata and snippets
// never become evidence. Keep provider order for ties, including time queries.
export function mailCandidates(rows: Envelope[], question: string, query: string) {
  if (rows.length > mailWindow) throw new Error("Mail search exceeded its limit");
  const unique = new Map<string, Envelope>();
  for (const row of rows) if (!unique.has(row.id)) unique.set(row.id, row);
  const topic = new Set(keywords(query));
  const context = new Set(keywords(question).filter(w => !topic.has(w)));
  const frequency = new Map<string, number>();
  const entries = [...unique.values()].map(({ id, subject, participants, preview }) => {
    const peers = keywords(participants ?? "");
    const header = new Set([...keywords(subject ?? ""), ...peers]);
    const found = new Set([...header, ...keywords(preview ?? "")].filter(w => context.has(w)));
    for (const w of found) frequency.set(w, (frequency.get(w) ?? 0) + 1);
    return { id, header, found, peers };
  });
  // In a large topic search, a distinct participant mentioned by the employee
  // can separate one conversation from unrelated mail with the same subject.
  // Retain other matches for context. Never narrow a folder-only request this way.
  const peerMatch = query && entries.length > 6 && entries.some(({ peers }) =>
    peers.some(w => context.has(w) && frequency.get(w) === 1));
  const ranked = entries.map(({ id, header, found }) => {
    let score = 0;
    for (const w of found) score += Math.log((entries.length + 1) / (frequency.get(w)! + 1));
    return { id, score, subject: [...topic].filter(t => header.has(t)).length };
  });
  return ranked.filter(row => !peerMatch || row.score > 0)
    .sort((a, b) => b.score - a.score || b.subject - a.subject).slice(0, mailShortlist).map(row => row.id);
}
