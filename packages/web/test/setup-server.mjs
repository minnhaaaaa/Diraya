// Only the parent test can supply a view, never a browser request.
import { once } from "node:events";
import { createServer } from "node:http";
import next from "next";

if (!process.send) throw new Error("Run from setup.spec.ts");
let view;
globalThis.dirayaSetup = { view: async () => view };
const app = next({ dev: false });
await app.prepare();
const server = createServer(app.getRequestHandler());
await once(server.listen(0, "127.0.0.1"), "listening");
process.on("message", (nextView) => {
  view = nextView;
  process.send("ready");
});
process.on("disconnect", async () => {
  server.closeAllConnections();
  server.close();
  await app.close();
});
process.send(`http://127.0.0.1:${server.address().port}/setup`);
