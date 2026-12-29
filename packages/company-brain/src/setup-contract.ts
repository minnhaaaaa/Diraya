// The only customer settings that may reach the browser. Credentials never cross this interface.
export type SetupView = { state: "signed-out" } | {
  state: "admin";
  tenant: string;
  organisation: string;
  csrf: string;
  version: number;
  consent: boolean;
  sites?: {site: string; label: string}[];
  defaults?: {gemini?: string; openai?: string};
  defaultDays?: string;
  indexRequested?: boolean;
  provider?: "openai" | "gemini";
  model?: string;
  site?: string;
  audience?: "all" | "selected";
  employees?: string;
  retentionDays?: string;
  phase: "draft" | "queued" | "provisioning" | "active" | "failed";
  reason?: "capacity" | "provision" | "start";
  appReady: boolean;
  workerReady: boolean;
  sourcesUrl?: string;
};

export type Setup = {
  view(headers: Headers): Promise<SetupView | undefined>;
  signIn(request: Request): Promise<Response>;
  consent(request: Request): Promise<Response>;
  settings(request: Request): Promise<Response>;
};
