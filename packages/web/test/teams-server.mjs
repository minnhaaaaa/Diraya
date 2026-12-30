// Exercise the production request path with controlled host results on loopback only.
import { once } from "node:events";
import { createServer } from "node:http";
import next from "next";
import { application } from "../../company-brain/src/application-server.ts";
import { routeApplications } from "../../teams-host/src/routing.ts";

if (!process.send) throw new Error("Run from startup.spec.ts");
const web = application({}, {}, {
  async receive(request) {
    const { type, value } = await request.json();
    const body = { id: "exchange", connectionName: "diraya", token: value.token };
    if (type === "fallback") return { status: 412, body: { ...body, failureDetail: "Sign in" } };
    if (type === "success") return { status: 200, body };
    if (type === "no-token") return { status: 404 };
    if (type === "outage") return { status: 503, body };
    return { status: 200 };
  },
  async deliverOnce() { throw new Error("Unexpected delivery"); },
}, async () => {});
globalThis.dirayaApplication = routeApplications(new Map([["trial", web.api]]));
const app = next({ dev: false });
await app.prepare();
const server = createServer(app.getRequestHandler());
await once(server.listen(0, "127.0.0.1"), "listening");
process.send(`http://127.0.0.1:${server.address().port}/api/teams`);
