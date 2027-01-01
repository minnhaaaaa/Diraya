export const sourceNames = Object.freeze([
  "sharepoint",
  "outlook",
  "teams",
  "teamsChannels",
  "teamsMeetings",
  "gmail",
  "slack",
  "github",
  "entra",
] as const);
// A distinct opt-in scope. Never accept this as a named Teams chat ID.
export const employeeChats = "employee-chats";

// Keep the team and channel paired. Neither ID alone is an approved resource.
export function teamsChannel(resource: string) {
  const match = /^([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}):(19:[\w.=-]+@thread\.(?:tacv2|skype))$/.exec(resource);
  return match && { teamId: match[1]!, channelId: match[2]! };
}

// One GitHub repository in lower-case owner/name form, never an owner or pattern.
export function githubRepository(resource: string) {
  return /^[a-z0-9](?:-?[a-z0-9]){0,38}\/(?!\.{1,2}$)[a-z0-9._-]{1,100}$/.test(resource);
}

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
