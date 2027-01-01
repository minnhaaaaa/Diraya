import { twilioVoice, type Voice } from "@diraya/company-brain";
import type { Settings } from "./deployment.ts";
import type { Address } from "./activity.ts";
import type { Locale } from "./replies.ts";
import { teamsAlerts } from "./teams-alerts.ts";
import { personalChoices, personalGrant } from "./personal.ts";

export type CallPilot = {
  actor: string; activation: string; verifiedPhone: string; until: number; voice: Voice;
  gap(): void;
};

// Supplied only after ownership verification and explicit cost authorisation.
export function callPilot(tenant: string, raw: string, gap: () => void): CallPilot {
  const v = JSON.parse(raw);
  const until = Date.parse(v.until);
  if (v.tenant !== tenant || !v.actor || v.verified !== true || v.maxCalls !== 1 ||
      !/^\+[1-9]\d{7,14}$/.test(v.verifiedPhone) || !v.activation || !v.secret ||
      !Number.isFinite(until) || until > Date.now()+3600000) throw Error("Invalid phone pilot");
  const voice = twilioVoice({account:v.account,from:v.from,secret:async()=>v.secret,destinations:[v.verifiedPhone]});
  return {actor:v.actor,activation:v.activation,verifiedPhone:v.verifiedPhone,until,voice,gap};
}

export async function changePilot(settings: Settings, to: Address, language: Locale,
  prompt: unknown, start: boolean) {
  const pilot=settings.callPilot;
  const {tenant,db}=settings;
  if (!pilot || to.group || to.tenant!==tenant || to.actor!==pilot.actor || typeof prompt!=="string") return false;
  const {actor,activation,verifiedPhone,until,voice,gap}=pilot;
  const key=[tenant,activation,actor];
  const result=await db.query<{revision:string}>(`UPDATE teams_personal_choices
    SET prompt=NULL,prompt_until=NULL,conversation=NULL WHERE tenant=$1 AND actor=$2
    AND conversation=$3 AND prompt::text=$4 AND prompt_until>clock_timestamp()
    RETURNING revision::text`,[tenant,actor,to.conversation,prompt]);
  const row=result.rows[0];
  if (!row) return false;
  if (!start) {
    await db.query(`UPDATE inbox_call_pilots SET stopped=true WHERE tenant=$1 AND activation=$2 AND actor=$3`,key);
    return true;
  }
  if (until<=Date.now() || !row.revision || !await personalGrant(settings,actor,"outlook")) return false;
  const end=Math.min(until,Date.now()+900000);
  const created=await db.query(`INSERT INTO inbox_call_pilots(tenant,activation,actor,until_at)
    VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING activation`,[...key,new Date(end)]);
  if (!created.rows.length) return false;
  const controller=new AbortController();
  const active="tenant=$1 AND activation=$2 AND actor=$3 AND NOT stopped AND until_at>clock_timestamp()";
  const monitor=teamsAlerts(settings,to,activation,{
    async current(){
      if (Date.now()>=end || (await personalChoices(db,tenant,actor)).revision!==row.revision ||
          !(await db.query("SELECT 1 FROM inbox_call_pilots WHERE "+active,key)).rows.length) {
        controller.abort();
        return null;
      }
      return {tenant,actor,activation,mailbox:actor,conversation:to.conversation,verifiedPhone,language,
        revision:row.revision,priorities:[],optedIn:true,monitoring:true,calls:true};
    },
    async reserve(_,revision,operation){
      if (revision!==row.revision) return false;
      return (await db.query("UPDATE inbox_call_pilots SET reserved=$4 WHERE "+active+
        " AND reserved IS NULL RETURNING reserved",[...key,operation])).rows.length===1;
    },
  },voice);
  await monitor.activate();
  const timer=setTimeout(()=>controller.abort(),Math.max(0,end-Date.now()));
  timer.unref();
  void monitor.run(controller.signal,10000,()=>{ if (!controller.signal.aborted) gap(); })
    .catch(gap).finally(()=>clearTimeout(timer));
  return true;
}
