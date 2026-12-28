import type { SourceAdmin, SourceCommand, SourceResult } from "./source-contract.ts";

// Only request handlers cross from the Node startup module into Next.js.
export interface Application {
  ready(): Promise<boolean>;
  adminSignIn?: (request: Request) => Promise<Response>;
  sources(
    headers: Headers,
    change?: { admin: SourceAdmin; command: SourceCommand },
  ): Promise<{ admin: SourceAdmin; language: "en" | "ar"; result: SourceResult } | null>;
  personal(request: Request): Promise<200 | 202 | 401 | 403 | 412 | 503>;
}
