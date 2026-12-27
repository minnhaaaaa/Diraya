// Sends simulated Teams messages to the host over local HTTP. No tenant,
// mailbox, model or network service is used.
import type { AddressInfo } from "node:net";
import { serve } from "../src/index.ts";
import { replyText, simulate } from "./world.ts";

const world = await simulate();
const server = await serve(world.handle, Number(process.env.PORT ?? 0));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/messages`;
console.log("Simulated organisation. Host listening on " + url + "\n");

async function say(actor: string, id: string, text: string, bearer?: string) {
  const before = world.sent.length;
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: "Bearer " + (bearer ?? (await world.token())) },
    body: JSON.stringify(world.activity(actor, id, text)),
  });
  await world.settle();
  console.log(`${actor}: ${text}\n  HTTP ${response.status}`);
  for (const { reply } of world.sent.slice(before))
    console.log("  Diraya: " + replyText(reply).replaceAll("\n", "\n          "));
  console.log();
}

const question = "What delivery date is in the supplier agreement?";
await say("sara", "1", question);
await say("omar", "2", question);
await say("omar", "3", "When does the office reception open every morning?");
await say("stranger", "4", question);
await say("sara", "5", question, "forged-token");

world.state.failModel = true;
console.log("— The model goes down —");
await say("sara", "6", question);
world.state.failModel = false;
await world.later();
const before = world.sent.length;
await world.retry();
console.log("— The model is back and the retry worker runs —");
for (const { to, reply } of world.sent.slice(before))
  console.log(`  Diraya to ${to}: ` + replyText(reply).replaceAll("\n", "\n          ") + "\n");
console.log("Events: " + world.events.join(", "));
server.close();
await world.db.close();
