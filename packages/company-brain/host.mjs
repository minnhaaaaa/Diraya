// Loads the Teams host. It contains no settings or credentials.
export { routeApplications } from "../teams-host/src/routing.ts";
export { createHost } from "../teams-host/src/production.ts";
export { createSetup } from "../teams-host/src/enrol.ts";
export { installationClients } from "../teams-host/src/rollout.ts";
export { personalSources } from "../teams-host/src/source-connections.ts";
export { watchConsent } from "../teams-host/src/watch-consent.ts";
