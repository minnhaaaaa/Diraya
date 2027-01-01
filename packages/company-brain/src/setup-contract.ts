export type WorkOptions = {
  outlook?: boolean;
  gmail?: boolean;
  gmailDomain?: string;
  channels?: { id: string; label: string }[];
  slack?: { id: string; label: string }[];
  github?: { id: string; label: string }[];
  shareMail?: boolean;
  autoGroups?: boolean;
  directInvitations?: boolean;
  pairMail?: ("outlook" | "gmail")[];
  groups?: { key: string; id: string; label: string; backup?: string }[];
  personalChats?: boolean;
  teamsMeetings?: boolean;
  chats?: { id: string; label: string }[];
  actions?: {
    key: string;
    actors: string[];
    minutes: number;
    mail?: { action: "outlook_draft" | "outlook_send"; to: string[]; cc?: string[]; bcc?: string[] };
    documents?: { folder: string; name: string; title: string }[];
  }[];
  background?: { actors: string[]; until: string };
};
export type WorkFeatures = {
  invitations?: boolean;
  outlook: boolean; chats: boolean; channels: boolean; teamsMeetings: boolean; gmail: boolean; slack: boolean; github: boolean;
  actions: boolean; background: boolean;
};

export type Provider = "openai" | "gemini" | "claude" | "grok" | "cloudflare";
export type EmbeddingProvider = "openai" | "gemini";
export type InstallationProgress = {
  state: "pending" | "running" | "complete" | "attention";
  verified: number;
  skipped: number;
  failed: number;
  pending: number;
  total: number;
};

// The only customer settings that may reach the browser. Credentials never cross this interface.
export type SetupView = { state: "signed-out" } | {
  state: "admin";
  work?: WorkOptions;
  workFeatures?: WorkFeatures;
  tenant: string;
  organisation: string;
  csrf: string;
  version: number;
  consent: boolean;
  sites?: {site: string; label: string}[];
  defaults?: Partial<Record<Provider, string>>;
  defaultDays?: string;
  indexRequested?: boolean;
  canInstall?: boolean;
  freeAvailable?: boolean;
  installRequested?: boolean;
  installation?: InstallationProgress;
  provider?: Provider;
  embeddingProvider?: EmbeddingProvider;
  model?: string;
  site?: string;
  audience?: "all" | "selected";
  employees?: string;
  retentionDays?: string;
  phase: "draft" | "queued" | "provisioning" | "active" | "failed";
  reason?: "capacity" | "provision" | "start" | "delayed";
  appReady: boolean;
  workerReady: boolean;
  sourcesUrl?: string;
};

export type PlaygroundSource = "sharepoint" | "outlook" | "teams" | "teamsChannels" | "gmail" | "slack" | "github";
export type PlaygroundQuery = { question: string; source: PlaygroundSource };
export type PlaygroundResult = {
  baseline: string;
  answer: string | null;
  citations: { title: string; url: string; page?: number; version?: string }[];
};
export type Playground = (headers: Headers, version: number, query?: PlaygroundQuery) =>
  Promise<PlaygroundResult | { sources: PlaygroundSource[] } | null>;

export type Setup = {
  playground?: Playground;
  pdf?(request: Request): Promise<Response>;
  personalSources?(request: Request): Promise<Response>;
  watch?(request: Request): Promise<Response>;
  view(headers: Headers): Promise<SetupView | undefined>;
  signIn(request: Request): Promise<Response>;
  consent(request: Request): Promise<Response>;
  settings(request: Request): Promise<Response>;
};
