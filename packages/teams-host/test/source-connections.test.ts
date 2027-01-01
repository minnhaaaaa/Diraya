import { test, after } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { enrolments } from "../../company-brain/src/enrolment.ts";
import assert from "node:assert/strict";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { calculatePKCECodeChallenge } from "openid-client";
import type { Database } from "@diraya/company-brain";
import { personalSources, sourceConnections } from "../src/source-connections.ts";
import { personalChoices, type PersonalSource } from "../src/personal.ts";
import { savePersonal } from "../src/personal-settings.ts";
import type { Settings } from "../src/deployment.ts";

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

async function connectionsDb() {
  const pg = new PGlite({extensions:{vector}});
  after(() => pg.close());
  for (const path of ["../../company-brain/schema.sql", "../../company-brain/assignments.sql", "../schema.sql"])
    await pg.exec(await readFile(new URL(path, import.meta.url), "utf8"));
  return pg;
}

async function link(enabled: PersonalSource[], locale: "en" | "ar" = "en", action = false, pg?: PGlite,
  member?: { id: string; key: string }) {
  const employee = member?.id ?? actor;
  const state = {
    revision: pg ? randomUUID() : "1", renewals: [] as string[], notifications: [] as string[],
    fault: "", onRefresh: async () => {}, enabled, active: true, selected: true, actor: employee, workspace: "T123",
    domain: "example.org", invalidScope: false, omittedScope: "", slackUser: "U123", redirect: "", exchanges: 0,
    githubUser: 42, githubGrant: {}, githubPermissions: {metadata:"read",contents:"read",issues:"read",pull_requests:"read"} as Record<string,string>,
  };
  if (pg) await pg.query(
    "INSERT INTO teams_personal_choices (tenant,actor,revision,enabled,decided_at) VALUES($1,$2,$3,$4,now()) " +
    "ON CONFLICT (tenant,actor) DO UPDATE SET enabled=$4,revision=$3,connections='{}'",
    [tenant, employee, state.revision, enabled]);
  const db = {
    transaction: pg?.transaction.bind(pg),
    async query(sql: string, bind: string[]) {
      assert.equal(bind[0], tenant);
      if (sql.includes("teams_personal_choices")) {
        assert.equal(bind[1], employee);
        if (pg) return pg.query(sql, bind);
        return {rows: [{enabled: state.enabled, revision: state.revision}]};
      }
      return {rows: [{resources: state.selected ? ["me", "chat", "channel", "T123:C999", "sample/handbook"] : []}]};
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
    if (url.startsWith("https://api.github.com/")) {
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer ghu_member");
      if (url.endsWith("/user")) return Response.json({id:state.githubUser,type:"User",login:"sample"});
      assert.equal(url,"https://api.github.com/user/installations?per_page=100");
      return Response.json({total_count:1,installations:[{permissions:state.githubPermissions}]});
    }
    if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer mail");
      return Response.json({sub:"google-subject",hd:state.domain,email_verified:true});
    }
    state.exchanges++;
    const form = new URLSearchParams(String(init.body));
    const auth = new URL(state.redirect).searchParams;
    if (url === "https://github.com/login/oauth/access_token") {
      assert.equal(new Headers(init.headers).get("accept"),"application/json");
      assert.equal(form.get("client_id"),"github-id");
      if (form.get("grant_type") === "refresh_token") {
        state.renewals.push(form.get("refresh_token")!);
        if (state.fault) return Response.json({error:state.fault});
      } else {
        assert.equal(form.get("code"),"return-code");
        assert.equal(form.get("redirect_uri"),origin + "/setup/sources/github");
        assert.equal(await calculatePKCECodeChallenge(form.get("code_verifier")!),auth.get("code_challenge"));
      }
      return Response.json({access_token:"ghu_member",token_type:"bearer",scope:"",expires_in:28800,
        refresh_token:"ghr_unit" + state.renewals.length,refresh_token_expires_in:15897600,...state.githubGrant});
    }
    if (form.get("grant_type") === "refresh_token") {
      state.renewals.push(form.get("refresh_token")!);
      assert.ok(google || url === login + "/oauth2/v2.0/token");
      await state.onRefresh();
      if (state.fault) return Response.json({error:state.fault},{status:state.fault === "invalid_grant" ? 400 : 503});
      const scope = google ? gmail : form.get("scope")!;
      return Response.json({access_token:google ? "mail" : "graph",token_type:"Bearer",expires_in:3600,
        refresh_token:"unit-rotated-" + state.renewals.length,scope:state.invalidScope ? "User.Read" : scope});
    }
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
    return Response.json({ id_token, refresh_token: pg && (google || auth.get("scope")!.includes("offline_access"))
      ? member?.id ?? "unit-private-renewal" : undefined, token_type:"Bearer", expires_in:3600, access_token:google ? "mail" : "graph",
      scope: state.invalidScope ? "User.Read" : auth.get("scope")!.split(" ").filter(s => s !== state.omittedScope).join(" ") });
  };
  const policy = { revision:"pilot", teamsMeetings:true, outlook:true, gmail:true, gmailDomain:"example.org",
    actions: [{key:"news",actors:[actor], minutes:5, mail:{action:"outlook_send" as const,to:["employee@example.org"]}}],
    github:[{id:"sample/handbook",label:"Handbook"}], slack:[{id:"T123:C999",label:"Selected"}], chats:[{id:"chat",label:"Chat"}], channels:[{id:"channel",label:"Channel"}] };
  const registry = enrolments(db,member?.key ?? randomBytes(32).toString("base64url"),1);
  const restart = (version = 1) => sourceConnections({ db, tenant, appId, secret:"unit", policy,
    vault: pg && registry.sourceVault({tenant, version}),
    env:{DIRAYA_ADMIN_ORIGIN:origin, DIRAYA_GMAIL_CLIENT_ID:"google-id", DIRAYA_GMAIL_CLIENT_SECRET:"unit",
      DIRAYA_SLACK_CLIENT_ID:"slack-id", DIRAYA_SLACK_CLIENT_SECRET:"unit",
      DIRAYA_GITHUB_CLIENT_ID:"github-id", DIRAYA_GITHUB_CLIENT_SECRET:"unit"},
    active: async id => state.active && id === employee }, request);
  const apiClient = restart();
  const card = await apiClient.connectPersonal(employee, enabled, locale, async name => { state.notifications.push(name); });
  assert.ok(card && "attachments" in card);
  const content = card.attachments[0]!.content as {actions:{url:string}[]};
  if (enabled.includes("outlook")) assert.match(JSON.stringify(content), /Choose one Microsoft option/);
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
  return {state, start, callback, first:callback(first), restart, db, policy, ...apiClient};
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
  f.state.active=false;
  assert.equal(await f.connectPersonal(actor,[],"en"), undefined);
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

test("GitHub accepts only a read-only, renewable app grant after verifying the Teams user", async () => {
  for (const change of [{}, {githubPermissions:{metadata:"read",contents:"write"}}, {githubUser:0},
    {githubGrant:{access_token:"gho_member"}}, {githubGrant:{scope:"repo"}}, {githubGrant:{refresh_token:undefined}},
    {githubGrant:{expires_in:undefined}}, {githubGrant:{error:"bad_verification_code"}}]) {
    const f = await link(["github"]);
    assert.equal(f.first.auth.get("scope"),"openid profile "+api+"User.Read");
    const next = f.callback(await f.first.done());
    assert.equal(new URL(f.state.redirect).origin,"https://github.com");
    assert.equal(next.auth.get("scope"),"offline_access");
    assert.equal(next.auth.get("code_challenge_method"),"S256");
    assert.equal(next.auth.get("allow_signup"),"false");
    Object.assign(f.state,change);
    const ok = Object.keys(change).length === 0;
    assert.equal((await next.done()).status,ok ? 200 : 403,JSON.stringify(change));
    assert.deepEqual(await f.personalToken(actor,"github","1"),ok ? {token:"ghu_member",subject:"42"} : null);
    assert.equal((await next.done()).status,403);
  }
});

test("GitHub renews with a rotated credential, rejects another account and forgets withdrawn access", async () => {
  const pg = await connectionsDb();
  const f = await link(["github"],"ar",false,pg);
  assert.equal((await f.callback(await f.first.done()).done()).status,200);
  assert.deepEqual(f.state.notifications,["GitHub"]);
  assert.deepEqual(Object.keys(await stored(pg)),["github"]);
  assert.doesNotMatch(JSON.stringify(await stored(pg)),/ghu_|ghr_/);
  const get = () => f.restart().personalToken(actor,"github",f.state.revision);
  assert.equal((await get())?.token,"ghu_member");
  assert.equal((await get())?.token,"ghu_member");
  assert.deepEqual(f.state.renewals,["ghr_unit0","ghr_unit1"]);
  f.state.githubUser = 43;
  assert.equal(await get(),null);
  f.state.githubUser = 42;
  f.state.githubPermissions = {contents:"write"};
  assert.equal(await get(),null);
  f.state.fault = "temporarily_unavailable";
  assert.equal(await get(),null);
  assert.ok((await stored(pg)).github);
  f.state.fault = "bad_refresh_token";
  assert.equal(await get(),null);
  assert.deepEqual(await stored(pg),{});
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

async function stored(pg: PGlite) {
  const {rows} = await pg.query<{connections:Record<string,string>}>(
    "SELECT connections FROM teams_personal_choices WHERE tenant=$1 AND actor=$2", [tenant,actor]);
  return rows[0]!.connections;
}

test("Microsoft access survives restarts, rotates once for concurrent questions and keeps send separate", async () => {
  const pg = await connectionsDb();
  const sources: PersonalSource[] = ["teams","teamsChannels","teamsMeetings","outlook"];
  for (const actions of [false,true]) {
    const f = await link(sources,"en",actions,pg);
    const rev = f.state.revision;
    assert.ok(f.first.auth.get("scope")!.includes("offline_access"));
    assert.equal(f.first.auth.get("scope")!.includes("Mail.Send"),actions);
    assert.deepEqual(f.state.notifications,[]);
    assert.equal((await f.first.done()).status,200);
    assert.deepEqual(f.state.notifications,["Microsoft"]);
    const before = await stored(pg);
    assert.deepEqual(Object.keys(before),["microsoft"]);
    assert.doesNotMatch(JSON.stringify(before), /unit-private|graph|Mail.Read|Chat.Read/);
    assert.equal(await f.restart(2).personalToken(actor,"teams",rev),null);
    assert.equal(await f.restart().personalToken(actor,"gmail",rev),null);
    const fresh = f.restart();
    const answers = await Promise.all(sources.flatMap(source => Array.from({length:10},() =>
      fresh.personalToken(actor, source, rev))));
    assert.ok(answers.every(a => a?.subject === actor && a.token === "graph" && a.mailActions === actions));
    const settings = await fresh.connectPersonal(actor,sources,"en");
    if (actions) assert.equal(settings,undefined);
    else assert.match(JSON.stringify(settings),/Outlook is connected. Extra mail access is optional/);
    assert.deepEqual(f.state.renewals,["unit-private-renewal"]);
    assert.notDeepEqual(before, await stored(pg));
    assert.equal((await f.restart().personalToken(actor,"outlook",rev))?.mailActions, actions);
    assert.deepEqual(f.state.renewals,["unit-private-renewal","unit-rotated-1"]);
    assert.deepEqual(f.state.notifications,["Microsoft"]);
  }
});

test("a temporary failure can recover, revoked access cannot renew and disconnect wins a race", async () => {
  const pg = await connectionsDb();
  const f = await link(["teams"],"en",false,pg);
  assert.equal((await f.first.done()).status,200);
  const fresh = f.restart();
  const read = () => fresh.personalToken(actor,"teams",f.state.revision);
  f.state.selected = false;
  assert.equal(await read(),null);
  f.state.selected = true;
  f.state.active = false;
  assert.equal(await read(),null);
  f.state.active = true;
  assert.equal(f.state.renewals.length,0);
  f.state.fault = "temporarily_unavailable";
  assert.equal(await read(),null);
  assert.ok((await stored(pg)).microsoft);
  f.state.fault = "";
  f.state.actor = other;
  assert.equal(await read(),null);
  f.state.actor = actor;
  f.state.invalidScope = true;
  assert.equal(await read(),null);
  f.state.invalidScope = false;
  assert.equal((await read())?.token,"graph");
  f.state.fault = "invalid_grant";
  assert.equal(await f.restart().personalToken(actor,"teams",f.state.revision),null);
  assert.deepEqual(await stored(pg),{});
  const g = await link(["teams"],"en",false,pg);
  assert.equal((await g.first.done()).status,200);
  g.state.onRefresh = async () => {
    await pg.exec("UPDATE teams_personal_choices SET enabled='{}',revision=gen_random_uuid(),connections='{}'");
  };
  assert.equal(await g.restart().personalToken(actor,"teams",g.state.revision),null);
  assert.deepEqual(await stored(pg),{});
});

test("Workspace and Slack survive restart without retaining the initial Microsoft proof", async () => {
  const pg = await connectionsDb();
  for (const source of ["gmail","slack"] as const) {
    const f = await link([source],"en",false,pg);
    assert.equal(f.first.auth.get("scope"),"openid profile "+api+"User.Read");
    const proof = f.callback(await f.first.done());
    assert.deepEqual(f.state.notifications,[]);
    if (source === "gmail") assert.equal(proof.auth.get("access_type"),"offline");
    assert.equal((await proof.done()).status,200);
    assert.deepEqual(Object.keys(await stored(pg)),[source === "gmail" ? "google" : "slack"]);
    assert.doesNotMatch(JSON.stringify(await stored(pg)),/unit-private|member|google-subject/);
    assert.deepEqual(f.state.notifications,[source === "gmail" ? "Gmail" : "Slack"]);
    const get = () => f.restart().personalToken(actor,source,f.state.revision);
    assert.equal((await get())?.token,source === "gmail" ? "mail" : "member");
    f.state.domain = "wrong.example";
    f.state.slackUser = "U999";
    assert.equal(await get(),null);
  }
});

test("adding Gmail leaves Microsoft connected, while changing Microsoft choices requires a fresh grant", async () => {
  const pg = await connectionsDb();
  const f = await link(["teams"],"en",false,pg);
  assert.equal((await f.first.done()).status,200);
  const old = await stored(pg);
  const to = { tenant, actor, conversation:"private", id:"turn", serviceUrl:origin, bot:{id:"bot"}, from:{id:actor} };
  const settings = { ...f.restart(), db:f.db, policy:f.policy, tenant, eligible:async () => true,
    limits:{tools:["teams","gmail","teamsMeetings"]}, accounts:{employee:() => true} } as unknown as Settings;
  async function change(sources: PersonalSource[]) {
    const prompt = randomUUID();
    await pg.query("UPDATE teams_personal_choices SET offered=$1,prompt=$2,conversation=$3,prompt_until=now()+interval '1 minute'",
      [sources,prompt,to.conversation]);
    const values = Object.fromEntries(sources.map(s => [s,"true"]));
    return JSON.stringify(await savePersonal(settings,to,{prompt,action:"save-personal",...values},"en"));
  }
  const reply = await change(["teams","gmail"]);
  assert.match(reply, /Connect Gmail/);
  assert.doesNotMatch(reply, /Connect Microsoft/);
  const { revision } = await personalChoices(f.db,tenant,actor);
  assert.notEqual(revision, f.state.revision);
  assert.ok((await stored(pg)).microsoft);
  assert.notDeepEqual(await stored(pg),old);
  assert.equal((await f.restart().personalToken(actor,"teams",revision))?.subject,actor);
  assert.equal(await f.restart().personalToken(actor,"teams",f.state.revision),null);
  assert.match(await change(["teams","teamsMeetings"]),/Connect Microsoft/);
  assert.deepEqual(await stored(pg),{});
  assert.equal(await f.restart().personalToken(actor,"teams",revision),null);
});

test("a shared host restores only the right employee under concurrent cold-start traffic", async t => {
  const pg = await connectionsDb();
  const key = randomBytes(32).toString("base64url");
  const employees = await Promise.all(Array.from({length:25}, async () => {
    const id = randomUUID();
    const fixture = await link(["teams","teamsChannels"], "en", false, pg, {id,key});
    assert.equal((await fixture.first.done()).status,200);
    return {id,revision:fixture.state.revision};
  }));
  const removed = employees[0]!;
  const changed = employees[1]!;
  const disconnected = employees[2]!;
  const copied = await pg.query("UPDATE teams_personal_choices SET connections=(SELECT connections FROM teams_personal_choices " +
    "WHERE actor=$1) WHERE actor=$2 RETURNING 1", [employees[3]!.id, changed.id]);
  assert.equal(copied.rows.length,1);
  await pg.query("UPDATE teams_personal_choices SET connections='{}',enabled='{}',revision=gen_random_uuid() WHERE actor=$1",
    [disconnected.id]);
  const db = {
    query: (sql: string, args: string[]) => sql.includes("teams_personal_choices")
      ? pg.query(sql,args) : Promise.resolve({rows:[{resources:["chat","channel"]}]}),
  } as unknown as Database;
  const requests: string[] = [];
  const host = sourceConnections({db,tenant,appId,secret:"unit",env:{DIRAYA_ADMIN_ORIGIN:origin},
    vault:enrolments(db,key,1).sourceVault({tenant,version:1}),active:async id => id !== removed.id,
    policy:{ revision:"pilot",chats:[{id:"chat",label:"Chat"}],channels:[{id:"channel",label:"Channel"}] },
  },async (url,init) => {
    if (String(url) === api+"v1.0/me?$select=id,userType") {
      const id = new Headers(init?.headers).get("authorization")?.slice("Bearer test-".length);
      return Response.json({id,userType:"Member"});
    }
    assert.equal(String(url),login+"/oauth2/v2.0/token");
    const body = new URLSearchParams(String(init?.body));
    const id = body.get("refresh_token")!;
    requests.push(id);
    return Response.json({ access_token:"test-"+id, token_type:"Bearer", expires_in:3600, scope:body.get("scope") });
  });
  const start = performance.now();
  await Promise.all(employees.flatMap(({id,revision}, i) => Array.from({length:8}, async (_, j) => {
    const grant = await host.personalToken(id, j%2 ? "teams" : "teamsChannels", revision);
    if (i < 3) assert.equal(grant,null);
    else {
      assert.equal(grant?.subject,id);
      assert.equal(grant?.token,"test-"+id);
    }
  })));
  assert.deepEqual(requests.sort(),employees.slice(3).map(e => e.id).sort());
  t.diagnostic(JSON.stringify({ simulatedLookups:200, allowed:176, blocked:24, renewals:requests.length,
    elapsedMs:Math.round(performance.now()-start) }));
});
