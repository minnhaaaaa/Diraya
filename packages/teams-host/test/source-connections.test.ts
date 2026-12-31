import { test } from "node:test";
import assert from "node:assert/strict";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { calculatePKCECodeChallenge } from "openid-client";
import type { Database } from "@diraya/company-brain";
import { personalSources, sourceConnections } from "../src/source-connections.ts";
import type { PersonalSource } from "../src/personal.ts";

const tenant = "11111111-1111-4111-8111-111111111111";
const appId = "22222222-2222-4222-8222-222222222222";
const actor = "33333333-3333-4333-8333-333333333333";
const other = "44444444-4444-4444-8444-444444444444";
const origin = "https://diraya.example";
const login = "https://login.microsoftonline.com/" + tenant;
const keys = await generateKeyPair("RS256");
const key = { ...await exportJWK(keys.publicKey), kid: "test" };
const api = "https://graph.microsoft.com/";
const gmail = "https://www.googleapis.com/auth/gmail.readonly";

async function link(enabled: PersonalSource[], locale: "en" | "ar" = "en", action = false) {
  const state = {
    revision: "1", enabled, active: true, selected: true, actor, workspace: "T123",
    domain: "example.org", invalidScope: false, omittedScope: "", slackUser: "U123", redirect: "", exchanges: 0,
  };
  const db = {
    async query(sql: string, bind: string[]) {
      assert.equal(bind[0], tenant);
      if (sql.includes("teams_personal_choices")) {
        assert.equal(bind[1], actor);
        return {rows: [{enabled: state.enabled, revision: state.revision}]};
      }
      return {rows: [{resources: state.selected ? ["me", "chat", "channel", "T123:C999"] : []}]};
    },
  } as unknown as Database;
  const request: typeof fetch = async (input, init) => {
    assert.equal(init?.redirect, "error");
    assert.equal(init.cache, "no-store");
    const url = String(input);
    const google = url === "https://oauth2.googleapis.com/token";
    if (url === "https://www.googleapis.com/oauth2/v3/certs" || url === login + "/discovery/v2.0/keys")
      return Response.json({keys: [key]});
    if (url === api + "v1.0/me?$select=id,userType") {
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer graph");
      return Response.json({id: state.actor, userType: "Member"});
    }
    if (url === "https://slack.com/api/auth.test") {
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer member");
      return Response.json({ok: true, team_id: state.workspace, user_id: state.slackUser});
    }
    state.exchanges++;
    const form = new URLSearchParams(String(init.body));
    const auth = new URL(state.redirect).searchParams;
    assert.equal(form.get("redirect_uri"), auth.get("redirect_uri"));
    assert.equal(form.get("code"), "return-code");
    if (url === "https://slack.com/api/oauth.v2.access") {
      assert.equal(form.get("client_id"), "slack-id");
      return Response.json({ ok: true, team:{id:state.workspace}, access_token:"bot",
        authed_user:{ token_type:"user", access_token:"member", scope:"search:read.public", id:"U123" } });
    }
    assert.ok(google || url === login + "/oauth2/v2.0/token");
    assert.equal(form.get("client_id"), google ? "google-id" : appId);
    assert.equal(await calculatePKCECodeChallenge(form.get("code_verifier")!), auth.get("code_challenge"));
    const claims = google ? {hd:state.domain, email_verified:true} : {tid:tenant, oid:state.actor, ver:"2.0"};
    const id_token = await new SignJWT({...claims,nonce:auth.get("nonce")})
      .setIssuer(google ? "https://accounts.google.com" : login + "/v2.0")
      .setAudience(google ? "google-id" : appId).setSubject(google ? "google-subject" : "work-subject")
      .setIssuedAt().setExpirationTime("5m").setProtectedHeader({alg:"RS256",kid:"test"}).sign(keys.privateKey);
    return Response.json({ id_token, token_type:"Bearer", expires_in:3600, access_token:google ? "mail" : "graph",
      scope: state.invalidScope ? "User.Read" : auth.get("scope")!.split(" ").filter(s => s !== state.omittedScope).join(" ") });
  };
  const policy = { revision:"pilot", teamsMeetings:true, outlook:true, gmail:true, gmailDomain:"example.org",
    actions: [{key:"news",actors:[actor], minutes:5, mail:{action:"outlook_send" as const,to:["employee@example.org"]}}],
    slack:[{id:"T123:C999",label:"Selected"}], chats:[{id:"chat",label:"Chat"}], channels:[{id:"channel",label:"Channel"}] };
  const apiClient = sourceConnections({ db, tenant, appId, secret:"unit", policy,
    env:{DIRAYA_ADMIN_ORIGIN:origin, DIRAYA_GMAIL_CLIENT_ID:"google-id", DIRAYA_GMAIL_CLIENT_SECRET:"unit",
      DIRAYA_SLACK_CLIENT_ID:"slack-id", DIRAYA_SLACK_CLIENT_SECRET:"unit"},
    active: async id => state.active && id === actor }, request);
  const card = await apiClient.connectPersonal(actor, enabled, locale);
  assert.ok(card && "attachments" in card);
  const content = card.attachments[0]!.content as {actions:{url:string}[]};
  const start = content.actions[action ? 1 : 0]!.url;
  const first = await personalSources(new Request(start));
  assert.equal(first.status,303);
  function callback(response: Response) {
    state.redirect = response.headers.get("location")!;
    const auth = new URL(state.redirect).searchParams;
    const url = new URL(auth.get("redirect_uri")!);
    url.search = new URLSearchParams({code:"return-code",state:auth.get("state")!}).toString();
    const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
    return { auth, url, done: () => personalSources(new Request(url, {headers:{cookie}})) };
  }
  return {state, start, callback, first:callback(first), ...apiClient};
}

test("only selected Microsoft scopes, current actor and one-time browser binding can supply a grant", async () => {
  const f = await link(["teamsChannels","outlook"]);
  const {auth,url,done} = f.first;
  const scope = auth.get("scope")!.split(" ");
  assert.ok(scope.includes(api+"ChannelMessage.Read.All") && scope.includes(api+"Mail.Read"));
  assert.ok(!scope.includes(api+"Chat.Read") && !scope.includes(api+"Mail.Send") && !scope.includes("offline_access"));
  const expired = await personalSources(new Request(f.start));
  assert.equal(expired.status,403);
  assert.match(await expired.text(), /Connect sources/);
  assert.equal((await personalSources(new Request(url))).status,403);
  assert.equal(await f.personalToken(actor,"outlook","1"),null);
  assert.equal((await done()).status,200);
  assert.equal((await done()).status,403);
  assert.equal(f.state.exchanges,1);
  assert.equal((await f.personalToken(actor,"outlook","1"))?.subject,actor);
  assert.equal((await f.personalToken(actor,"teamsChannels","1"))?.token,"graph");
  assert.equal(await f.personalToken(actor,"teams","1"),null);
  assert.equal(await f.personalToken(other,"outlook","1"),null);
  assert.equal(await f.personalToken(actor,"outlook","2"),null);
  f.state.revision="2";
  f.state.enabled=[];
  await f.connectPersonal(actor,[],"en");
  assert.equal(await f.personalToken(actor,"outlook","1"),null);
});

test("meeting access requests only delegated calendar, meeting and attendance scopes after opt-in", async () => {
  const permissions = ["Calendars.ReadBasic", "OnlineMeetings.Read", "OnlineMeetingArtifact.Read.All"];
  const f = await link(["teamsMeetings"]);
  assert.deepEqual(f.first.auth.get("scope")!.split(" "),
    ["openid", "profile", api + "User.Read", ...permissions.map(p => api + p)]);
  assert.equal(await f.personalToken(actor, "teamsMeetings", "1"), null);
  assert.equal((await f.first.done()).status, 200);
  assert.equal((await f.personalToken(actor, "teamsMeetings", "1"))?.subject, actor);
  assert.equal(await f.personalToken(actor, "teams", "1"), null);
  assert.equal(await f.personalToken(actor, "outlook", "1"), null);
  const chat = await link(["teams"]);
  assert.doesNotMatch(chat.first.auth.get("scope")!, /Calendars|OnlineMeeting/);
  assert.equal((await chat.first.done()).status, 200);
  assert.equal(await chat.personalToken(actor, "teamsMeetings", "1"), null);
  const both = await link(["teams","teamsMeetings"]);
  assert.match(both.first.auth.get("scope")!, /Chat\.Read/);
  assert.equal((await both.first.done()).status, 200);
  assert.equal((await both.personalToken(actor, "teamsMeetings", "1"))?.subject, actor);
  assert.equal((await both.personalToken(actor, "teams", "1"))?.subject, actor);
  for (const scope of permissions) {
    const missing = await link(["teamsMeetings"]);
    missing.state.omittedScope = api + scope;
    assert.equal((await missing.first.done()).status, 403);
    assert.equal(await missing.personalToken(actor, "teamsMeetings", "1"), null);
  }
});

test("wrong employee, missing scope, stale choice, disabled source and removed member block account binding", async () => {
  for (const change of [{actor:other},{invalidScope:true},{revision:"2"},{selected:false},{active:false}]) {
    const f = await link(["teams"],"ar");
    Object.assign(f.state,change);
    const denied = await f.first.done();
    assert.equal(denied.status,403);
    assert.equal(denied.headers.get("content-language"),"ar");
    assert.equal(await f.personalToken(actor,"teams","1"),null);
    const recovery = await denied.text();
    assert.match(recovery, /ربط المصادر/);
    assert.doesNotMatch(recovery, /graph|return-code|secret/);
  }
});

test("Gmail uses the signed Workspace domain and Google subject after verifying the Teams user", async () => {
  for (const domain of ["example.org","other.org"]) {
    const f = await link(["gmail"]);
    assert.equal(f.first.auth.get("scope"),"openid profile "+api+"User.Read");
    const next = f.callback(await f.first.done());
    assert.ok(next.auth.get("scope")!.includes(gmail));
    f.state.domain=domain;
    assert.equal((await next.done()).status,domain==="example.org" ? 200:403);
    const granted=await f.personalToken(actor,"gmail","1");
    if (domain==="example.org") assert.equal(granted?.subject,"google-subject");
    else assert.equal(granted,null);
  }
});

test("Slack uses only the verified employee user token in the approved workspace", async () => {
  for (const change of [{},{workspace:"T456"},{slackUser:"U456"}]) {
    const f = await link(["slack"]);
    const next = f.callback(await f.first.done());
    assert.equal(next.auth.get("user_scope"),"search:read.public");
    assert.equal(next.auth.get("team"),"T123");
    Object.assign(f.state,change);
    const ok = Object.keys(change).length===0;
    assert.equal((await next.done()).status, ok?200:403);
    const account=await f.personalToken(actor,"slack","1");
    if (ok) assert.deepEqual(account,{token:"member",subject:"U123",workspace:"T123"});
    else assert.equal(account,null);
  }
});

test("a permitted send route still requires a separate choice from ordinary Outlook search", async () => {
  const search = await link(["outlook"]);
  assert.ok(!search.first.auth.get("scope")!.includes("Mail.Send"));
  assert.equal((await search.first.done()).status,200);
  assert.equal((await search.personalToken(actor,"outlook","1"))?.mailActions,false);
  const action = await link(["outlook"], "en", true);
  assert.ok(action.first.auth.get("scope")!.includes("Mail.Send"));
  assert.equal((await action.first.done()).status,200);
  assert.equal((await action.personalToken(actor,"outlook","1"))?.mailActions,true);
});

test("the website's Google sign-in credentials never enable employee mailbox access", () => {
  const s = sourceConnections({tenant,appId,secret:"unit",db:{} as Database,
    policy:{revision:"1",gmail:true,gmailDomain:"example.org"},
    env:{ DIRAYA_ADMIN_ORIGIN:origin, DIRAYA_GOOGLE_CLIENT_ID:"signin",DIRAYA_GOOGLE_CLIENT_SECRET:"unit" },
    active:async () => true});
  assert.equal(s.available("gmail"),false);
});
