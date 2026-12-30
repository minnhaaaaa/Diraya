import { test } from "node:test";
import assert from "node:assert/strict";
import { personalMessages } from "../src/messages.ts";
import { employeeChats } from "../src/source-contract.ts";
import type { Database } from "../src/db.ts";

test("employee chat search requires a current personal grant and tenant-owned thread on every read", async () => {
  const actor = "reader", tenant = "org", chatId = "19:work@unq.gbl.spaces", id = "123";
  const q = {actor, audience:[actor], assignment:"a", assignmentRevision:"1", purpose:"question"};
  let selected = [employeeChats], allowed = true, owner = tenant, posts = 0, revoke = false;
  const db = { async query() { return {rows:[{revision:"1",resources:selected}]}; } } as unknown as Database;
  const messages = personalMessages(db, tenant, {
    async delegated() {
      return allowed ? {token:"employee",actor,tenant,resources:[employeeChats],revision:"1"} : null;
    },
    async request(input, init) {
      const url = new URL(String(input));
      assert.equal(new Headers(init?.headers).get("authorization"),"Bearer employee");
      if (url.pathname.endsWith("/search/query")) return Response.json({value:[{hitsContainers:[{hits:[
        {resource:{id,chatId}},{resource:{id,chatId:"19:channel@thread.tacv2"}},
      ]}]}]});
      if (url.pathname.endsWith("/messages/"+id)) {
        posts++;
        return Response.json({id,chatId,etag:"1",createdDateTime:"2026-12-29",messageType:"message",
          body:{content:"The requested policy.",contentType:"text"},attachments:[]});
      }
      assert.equal(decodeURIComponent(url.pathname),"/v1.0/chats/"+chatId);
      if (revoke) allowed=false;
      return Response.json({id:chatId,tenantId:owner,chatType:"oneOnOne"});
    },
  }, async () => true);
  const check = async () => {};
  const stamp = await messages.available("teams",q,check);
  assert.ok(stamp);
  const find = () => messages.search("teams",q,check,"policy",stamp);
  const pages = await find();
  assert.equal(pages.size,1);
  assert.equal(posts,1);
  assert.equal(await messages.available("teams",{...q,audience:[actor,"other"]},check),undefined);
  owner="foreign";
  assert.equal((await find()).size,0);
  await assert.rejects(messages.reopen(q,[...pages.keys()],check,["teams"]));
  owner=tenant;
  revoke=true;
  await assert.rejects(find());
  allowed=true;
  selected=[];
  assert.equal(await messages.available("teams",q,check),undefined);
  assert.equal(posts,1);
});
