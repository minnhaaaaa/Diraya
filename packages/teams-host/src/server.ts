import { createServer } from "node:http";

const path = "/api/messages";
const maxBody = 256 * 1024;

// A thin Node adapter for running the handler without a web framework.
export function serve(handle: (request: Request) => Promise<Response>, port: number, hostname = "127.0.0.1") {
  const server = createServer(async (incoming, outgoing) => {
    const end = (code: number) => outgoing.writeHead(code).end();
    try {
      if (incoming.url?.split("?")[0] !== path) return end(404);
      if (incoming.method !== "POST") return end(405);
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of incoming) {
        size += chunk.length;
        if (size > maxBody) {
          outgoing.setHeader("Connection", "close");
          return end(413);
        }
        chunks.push(chunk);
      }
      const headers = new Headers();
      for (const name of ["authorization", "content-type"] as const) {
        const value = incoming.headers[name];
        if (value) headers.set(name, value);
      }
      const response = await handle(
        new Request("http://localhost" + path, { method: "POST", headers, body: Buffer.concat(chunks) }),
      );
      end(response.status);
    } catch {
      if (!outgoing.headersSent) end(500);
      else outgoing.destroy();
    }
  });
  return new Promise<typeof server>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, hostname, () => resolve(server));
  });
}
