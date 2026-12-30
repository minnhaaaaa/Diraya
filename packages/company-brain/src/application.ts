import type { SourceAdmin, SourceCommand, SourceResult } from "./source-contract.ts";

export type TokenExchangeReply = { id: string; connectionName: string; failureDetail?: string };

// Only request handlers cross from the Node startup module into Next.js.
export interface Application {
  ready(): Promise<boolean>;
  adminSignIn?: (request: Request) => Promise<Response>;
  sources(
    headers: Headers,
    change?: { admin: SourceAdmin; command: SourceCommand },
  ): Promise<{ admin: SourceAdmin; language: "en" | "ar"; result: SourceResult } | null>;
  personal(
    request: Request,
    onExchange?: (reply: TokenExchangeReply) => void,
  ): Promise<200 | 202 | 401 | 403 | 404 | 412 | 503>;
}
