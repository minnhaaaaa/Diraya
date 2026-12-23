export type Scope = { tenant: string; drive: string };
export type Request = {
  actor: string;
  audience: readonly string[];
  assignment: string;
  purpose: string;
};
export type Policy = (
  scope: Scope,
  action: "connect" | "sync" | "index" | "read" | "generate" | "disconnect",
  request?: Request,
) => Promise<boolean>;

export type FileRef = { item: string; etag: string };
export type Change = FileRef | { item: string; deleted: true };
export type Delta = { changes: Change[]; cursor: string; more: boolean };
export type Link = { title: string; url: string };

export interface Library extends Scope {
  changes(cursor: string | null): Promise<Delta>;
  isCurrent(file: FileRef): Promise<boolean>;
  download(file: FileRef): Promise<Uint8Array | null>;
  // Null means missing, inaccessible, or no longer at the indexed revision.
  inspect(file: FileRef, reader: string): Promise<Link | null>;
}

export type Evidence = { id: number; text: string };
export type Claim = { statement: string; evidence: number; quote: string };
export interface Models {
  // Stable embedding model + revision, never the provider credential.
  space: string;
  dimensions: number;
  embed(texts: string[], kind: "query" | "passage"): Promise<number[][]>;
  generate(question: string, evidence: Evidence[]): Promise<Claim[]>;
  verify(question: string, claims: Pick<Claim, "statement" | "quote">[]): Promise<boolean[]>;
}
