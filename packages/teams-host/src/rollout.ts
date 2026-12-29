import { entra, entraKeys } from "./entra.ts";
import { InstallationError, teamsInstallation } from "./installation.ts";

export function installationClients(manifest: string, appId: string, secret: string, request: typeof fetch = fetch) {
  const clients = new Map<string, ReturnType<typeof teamsInstallation>>();
  function unavailable(): Promise<never> { return Promise.reject(new InstallationError("catalog")); }
  return (tenant: string, approval: { manifest: string; appId: string }) => {
    // Never move a previous approval to a replacement package or application.
    if (approval.manifest !== manifest || approval.appId !== appId)
      return { members: unavailable, install: unavailable };
    let client = clients.get(tenant);
    if (!client) {
      const auth = entra({ tenant, appId, secret: async () => secret, keys: entraKeys(tenant) }, request);
      client = teamsInstallation(manifest, auth.service, appId, request);
      clients.set(tenant, client);
    }
    return client;
  };
}
