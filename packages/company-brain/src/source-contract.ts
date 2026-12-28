export const sourceNames = Object.freeze([
  "sharepoint",
  "outlook",
  "teams",
  "gmail",
  "slack",
  "entra",
] as const);
export type SourceName = (typeof sourceNames)[number];
export type SourceAdmin = Readonly<{ tenant: string; actor: string }>;
type Option = { id: string; label: string };
export type SourceGrant =
  | { state: "granted"; options: readonly Option[] }
  | { state: "disconnected" | "pending_consent" | "restricted" | "unavailable" };

export type SourceProgress = {
  files: number;
  pending: number;
  issues: number;
  scanned: boolean;
  scanFailed: boolean;
  oldestScanAt: number | null;
};
export type SourceRow = {
  source: SourceName;
  revision: string;
  status: Exclude<SourceGrant["state"], "granted"> | "ready" | "syncing" | "attention";
  active: boolean;
  action: "connect" | "configure" | null;
  selected: string[];
  options: Option[];
  progress?: SourceProgress;
};
export type SourceCommand =
  | { action: "list" }
  | ({ source: SourceName } & (
      | { action: "connect" }
      | { action: "save"; revision: string; resources: string[] }
      | { action: "disconnect"; revision: string }
      | { action: "confirm"; token: string }
    ));
export type SourceImpact = { files: number; assignments: number };
export type SourceResult =
  | { kind: "list"; rows: SourceRow[]; notifyFailed?: boolean }
  | { kind: "authorize"; path: string }
  | ({
      kind: "review";
      source: SourceName;
      token: string;
      removed: number;
      disconnect: boolean;
    } & SourceImpact);
