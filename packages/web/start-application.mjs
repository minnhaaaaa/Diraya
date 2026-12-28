import { once } from "node:events";
import { createServer } from "node:http";
import next from "next";
import { startApplication } from "../company-brain/src/web-start.ts";

// Own shutdown so Next and the host both finish their asynchronous cleanup.
const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
const stopped = new Promise((resolve) => {
  process.once("SIGINT", resolve);
  process.once("SIGTERM", resolve);
});
const app = next({ dev: false, port });
const web = await startApplication();
const server = createServer(app.getRequestHandler());
try {
  await app.prepare();
  await once(server.listen(port), "listening");
  console.log("Diraya application ready");
  await stopped;
} finally {
  try {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    await app.close();
  } finally {
    await web.stop().catch(() => {
      console.error("Diraya application shutdown failed");
      process.exitCode = 1;
    });
  }
}
