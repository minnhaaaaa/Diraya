export type Scope = { tenant: string; drive: string };
export type Request = Readonly<{
  actor: string;
  audience: readonly string[];
  assignment: string;
  // The host checks this version against the live assignment and its current membership.
  assignmentRevision: string;
  purpose: string;
}>;
export type Policy = (
  scope: Scope,
  action: "connect" | "sync" | "index" | "extract" | "read" | "generate" | "compare" | "disconnect",
  request?: Request,
) => Promise<boolean>;

export type FileRef = { item: string; etag: string };
export type Change = FileRef | { item: string; deleted: true };
export type Delta = { changes: Change[]; cursor: string; more: boolean };
export type Link = { title: string; url: string };

export interface Library extends Scope {
  changes(cursor: string | null): Promise<Delta>;
  isCurrent(file: FileRef): Promise<boolean>;
  download(file: FileRef, mail?: Readonly<{ reader: string; limit: number }>): Promise<Uint8Array | null>;
  // Null means missing, inaccessible, or no longer at the indexed revision.
  inspect(file: FileRef, reader: string): Promise<Link | null>;
}

export type Evidence = { id: number; text: string };
export type Claim = { statement: string; evidence: number; quote: string };
// A combined audit is valid only for the exact question, source and
// objective verifier that were used for this one model request.
export type QuestionAudit = {
  verifier: import("./completion.ts").ObjectiveVerifier;
  supported?: { question: string; quote: string };
};
export interface Models {
  baseline?(question: string): Promise<string>;
  assessMail?: import("./urgency.ts").AssessMail;
  interpret?: import("./intake.ts").Interpreter;
  planDraft?: import("./draft-planning.ts").DraftPlanner;
  plan?: import("./planning.ts").Planner;
  requestHelp?: import("./coordination.ts").RequestHelp;
  verifyObjective?: import("./completion.ts").ObjectiveVerifier;
  compare?: import("./conflicts.ts").Comparison;
  // Optional structured extraction uses this organisation's answer provider.
  graph?: import("./graph.ts").GraphModel;
  // Stable embedding model + revision, never the provider credential.
  space: string;
  dimensions: number;
  // Known quota reset, in epoch milliseconds. Keep source reconciliation running.
  pausedUntil?(): number | undefined;
  embed(texts: string[], kind: "query" | "passage"): Promise<number[][]>;
  // Report an explicit evidence gap separately from refusals or invalid output.
  generate(question: string, evidence: Evidence[], onMissingEvidence?: () => void): Promise<Claim[]>;
  verify(question: string, claims: Pick<Claim, "statement" | "quote">[], audit?: QuestionAudit): Promise<boolean[]>;
}
