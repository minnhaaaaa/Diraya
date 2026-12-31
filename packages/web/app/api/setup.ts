import "server-only";
import type { Setup } from "../../../company-brain/src/setup-contract";
export type { SetupView, Provider, WorkFeatures, WorkOptions } from "../../../company-brain/src/setup-contract";

export function setup() {
  return (globalThis as typeof globalThis & { dirayaSetup?: Setup }).dirayaSetup;
}

export function handler(name: "signIn" | "settings" | "consent" | "watch" | "personalSources" | "pdf") {
  return async (request: Request) => {
    let response: Response;
    try {
      response = (await setup()?.[name]?.(request)) ?? new Response(null, { status: 404 });
    } catch {
      response = new Response(null, { status: 503 });
    }
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  };
}
