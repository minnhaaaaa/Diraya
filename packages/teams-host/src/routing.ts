import type { Application } from "@diraya/company-brain";
import { activityBody, activityTenant } from "./activity.ts";
import { cookie, loginCookie, sessionCookie } from "./admin.ts";

// No fallback, retries against another company, forwarded identity headers or
// global "current tenant". Each selected host must authenticate the request.
export function routeApplications(apps: ReadonlyMap<string, Application>): Application {
  function fromCookie(headers: Headers, name: string) {
    const key = cookie(headers, name);
    return key?.includes(".") ? key.split(".", 1)[0] : undefined;
  }
  return {
    async ready() {
      // A database outage must not evict the shared replica for healthy tenants.
      return Promise.any(
        [...apps.values()].map(async (app) => {
          if (!(await app.ready())) throw new Error();
          return true;
        }),
      ).catch(() => false);
    },
    async personal(request, onExchange) {
      if (request.method !== "POST" || !request.headers.has("authorization")) return 401;
      try {
        const { raw, body } = await activityBody(request);
        const tenant = activityTenant(body);
        const app = tenant && apps.get(tenant);
        if (!app) return 401;
        // Pass the original bytes and bearer to the normal Bot Connector verifier.
        return app.personal(
          new Request(request.url, { method: "POST", headers: request.headers, body: raw }),
          onExchange,
        );
      } catch {
        return 401;
      }
    },
    async adminSignIn(request) {
      const params = new URL(request.url).searchParams.getAll("tenant");
      const tenant =
        request.method === "GET" && params.length === 1
          ? params[0]
          : request.method === "POST" && !params.length
            ? fromCookie(request.headers, loginCookie)
            : undefined;
      const app = tenant ? apps.get(tenant) : undefined;
      if (!app?.adminSignIn) return new Response(null, { status: 403 });
      return app.adminSignIn(request);
    },
    async sources(headers, change) {
      const tenant = fromCookie(headers, sessionCookie);
      if (!tenant || (change && change.admin?.tenant !== tenant)) return null;
      const page = await apps.get(tenant)?.sources(headers, change);
      return page?.admin.tenant === tenant ? page : null;
    },
  };
}
