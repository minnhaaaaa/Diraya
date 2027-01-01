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
      assert.equal(new Headers(init?.headers).get("prefer"),
        url.pathname.endsWith("/search/query") ? "include-unknown-enum-members" : null);
      if (url.pathname.endsWith("/search/query")) {
        const q = JSON.parse(String(init?.body)).requests[0];
        assert.deepEqual(q, {entityTypes:["chatMessage"],query:{queryString:'"policy"'},from:0,size:25});
        return Response.json({value:[{hitsContainers:[{hits:[
          {hitId:"opaque",summary:"no message ID",resource:{chatId}},
          {resource:{id,chatId,body:{content:"unverified snippet"}}},
          {resource:{id,chatId}},{resource:{id,chatId:"19:channel@thread.tacv2"}},
        ]}]}]});
      }
      if (url.pathname.endsWith("/messages/"+id)) {
        posts++;
        return Response.json({id,chatId,etag:"1",createdDateTime:"2026-12-29",messageType:"message",
          body:{content:"The requested policy.",contentType:"text"},attachments:[]});
      }
      assert.equal(decodeURIComponent(url.pathname),"/v1.0/chats/"+chatId);
      if (revoke) allowed=false;
      return Response.json({id:chatId,tenantId:owner,chatType:"oneOnOne",topic:"Unrequested metadata"});
    },
  }, async () => true);
  const check = async () => {};
  const stamp = await messages.available("teams",q,check);
  assert.ok(stamp);
  const find = () => messages.search("teams",q,check,"policy",stamp);
  const pages = await find();
  assert.equal(pages.size,1);
  assert.ok([...pages.values()][0]?.quote.endsWith("The requested policy."));
  assert.doesNotMatch([...pages.values()][0]!.quote, /Unrequested metadata/);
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

test("named Teams chat looks up only approved pages in English and Arabic and reopens original records", async () => {
  const actor = "reader", tenant = "org", chat = "19:allowed@thread.v2";
  const q = { actor, audience: [actor], assignment: "a", assignmentRevision: "1", purpose: "question" };
  const root = "/v1.0/chats/" + encodeURIComponent(chat) + "/messages";
  const db = { async query() { return { rows: [{revision:"1", resources:[chat]}] }; } } as unknown as Database;
  const calls: string[] = [];
  let allowed = true, withdraw = false, move = false, more = false, busy = false;
  const endpoint = "https://graph.microsoft.com" + root;
  let continuation = endpoint + "?$top=50&$skiptoken=old";
  const messages = personalMessages(db, tenant, {
    async delegated() {
      return allowed ? { token:"employee", actor, tenant, resources:[chat], revision:"1" } : null;
    },
    async request(input, init) {
      const url = new URL(String(input));
      calls.push(url.href);
      assert.equal(url.origin, "https://graph.microsoft.com");
      assert.equal(init?.method,"GET");
      assert.equal(new Headers(init?.headers).get("authorization"),"Bearer employee");
      assert.equal(init?.redirect, "error");
      const hit = { id:"2",chatId:chat,messageType:"message",
        body:{contentType:"html",content:"<p>ALPHA-60. تقريرُ الإدارة ٦٠. Stale list text.</p>"} };
      if (url.pathname === root + "/2") {
        return Response.json({ ...hit, chatId:move ? "other" : chat, etag:"1", createdDateTime:"2026-12-30",
          body:{contentType:"text",content:"Alpha-60. تقرير الإدارة 60. Approved original."} });
      }
      assert.equal(url.pathname, root);
      assert.equal(url.searchParams.get("$top"),"50");
      if (busy && calls.length <= 3) return Response.json({
        value:[{...hit, id:"new"+calls.length, body:{contentType:"text",content:"Unrelated"}}],
        "@odata.nextLink":endpoint + "?$top=50&$skiptoken=" + (calls.length === 3 ? "old" : calls.length)
      });
      if (more) return Response.json({value:[], "@odata.nextLink": endpoint + "?$top=50&$skiptoken=" + calls.length});
      if (url.searchParams.get("$skiptoken") === "old") return Response.json({value:[hit,hit]});
      if (withdraw) allowed = false;
      return Response.json({value:[
        {...hit,id:"wrong",chatId:"other"},
        {...hit,id:"deleted",deletedDateTime:"2026-12-30"},
        {...hit,id:"system",messageType:"systemEventMessage"},
        {...hit,id:"unrelated",body:{contentType:"text",content:"Unrelated"}},
      ],"@odata.nextLink":continuation});
    },
  }, async () => true);
  const check = async () => {};
  const stamp = await messages.available("teams",q,check);
  assert.ok(stamp);
  const find = (query: string) => messages.search("teams",q,check,query,stamp);
  for (const query of ["Alpha-60","تقرير الادارة 60"]) {
    calls.length = 0;
    const pages = await find(query);
    assert.deepEqual(calls,[endpoint + "?$top=50",continuation,endpoint + "/2"]);
    assert.equal(pages.size,1);
    const page = [...pages.values()][0]!;
    assert.match(page.quote,/Approved original/);
    assert.doesNotMatch(page.quote,/Stale list text/);
  }
  busy = true;
  calls.length = 0;
  assert.equal((await find("Alpha-60")).size,1);
  assert.equal(calls.length,5);
  busy = false;
  more = true;
  calls.length = 0;
  assert.equal((await find("Alpha-60")).size,0);
  assert.equal(calls.length,3);
  more = false;
  move = true;
  assert.equal((await find("Alpha-60")).size,0);
  move = false;
  for (const invalid of [endpoint.replace("allowed","other"),endpoint.replace("graph.microsoft.com","example.org")]) {
    calls.length = 0;
    continuation = invalid + "?$skiptoken=old";
    await assert.rejects(find("Alpha-60"));
    assert.equal(calls.length,1);
  }
  continuation = endpoint + "?$top=50&$skiptoken=old";
  calls.length = 0;
  withdraw = true;
  await assert.rejects(find("Alpha-60"));
  assert.equal(calls.length,1);
});

test("complete named chat rows skip only the initial GET and never survive a recheck", async () => {
  const actor = "reader", tenant = "org", chat = "19:allowed@thread.v2";
  const q = { actor, audience: [actor], assignment: "a", assignmentRevision: "1", purpose: "question" };
  const root = "/v1.0/chats/" + encodeURIComponent(chat) + "/messages";
  const db = { async query() { return { rows: [{ revision: "1", resources: [chat] }] }; } } as unknown as Database;
  const row = { id: "2", chatId: chat, messageType: "message", attachments: [], etag: "v1",
    createdDateTime: "2026-12-30", body: { contentType: "html", content: "<p>Delivery date is April.</p>" } };
  let grant = true, revoke = false, changed = false, hide = false;
  const calls: string[] = [];
  const messages = personalMessages(db, tenant, {
    async delegated() {
      return grant ? { token: "employee", actor, tenant, resources: [chat], revision: "1" } : null;
    },
    async request(input) {
      const path = new URL(String(input)).pathname;
      calls.push(path);
      if (path === root + "/2") return Response.json(changed ? { ...row, etag: "v2" } : row);
      assert.equal(path, root);
      if (revoke) grant = false;
      return Response.json({ value: [row] });
    },
  }, async text => !hide || !text.includes("April"));
  const check = async () => {};
  const stamp = await messages.available("teams", q, check);
  assert.ok(stamp);
  const find = () => messages.search("teams", q, check, "Delivery date", stamp);
  const pages = await find();
  assert.equal(pages.size, 1);
  assert.deepEqual(calls, [root]);
  const reopen = () => messages.reopen(q, [...pages.keys()], check, ["teams"]);
  assert.deepEqual(await reopen(), pages);
  changed = true;
  await assert.rejects(reopen());
  assert.deepEqual(calls, [root, root + "/2", root + "/2"]);
  hide = true;
  assert.equal((await find()).size, 0);
  revoke = true;
  await assert.rejects(find());
});
