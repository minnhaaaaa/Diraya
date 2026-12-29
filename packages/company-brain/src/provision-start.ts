import { control, supervise } from "./control.ts";
import { provisionTenant } from "./provision.ts";

const env = process.env;
const server = env.DIRAYA_PROVISION_URL;
if (!server || env.DIRAYA_APP_SECRET || env.DIRAYA_APP_ID)
  throw new Error("Use a dedicated private provisioner without Microsoft credentials");
const stop = new AbortController();
process.once("SIGTERM", () => stop.abort());
process.once("SIGINT", () => stop.abort());
const directory = await control(env);
try {
  await supervise(stop.signal, () => directory.registry.provisionOne(
    (tenant, password) => provisionTenant(server, tenant, password, env.DIRAYA_DATABASE_CA)));
} finally {
  await directory.close();
}
