"use client";

import { PageHero } from "../admin/PageHero";
import { useEffect, useRef, useState } from "react";
import { ArrowCounterClockwise, ArrowUp, ChatCircle, Play, Stop } from "@phosphor-icons/react";
import { sampleCase } from "./sampleCase";

import type { PlaygroundResult, PlaygroundSource } from "../../../company-brain/src/setup-contract";

type Connection = { model:string; sources:PlaygroundSource[]; csrf:string; version:number; sourcesUrl?:string };
type Turn = { question: string; replies: [string,string]; failed?: boolean; updated:boolean;
  citations?: PlaygroundResult["citations"]; source?: PlaygroundSource };
const turn = (question:string, updated:boolean):Turn => ({question, replies:["",""], updated});
const names = {sharepoint:"SharePoint",outlook:"Outlook",teams:"Teams chats",teamsChannels:"Teams channels",gmail:"Gmail",slack:"Slack",github:"GitHub"};

export function Playground({ ar, connection }: { ar:boolean; connection?:Connection }) {
  const [selected, setSelected] = useState(connection?.sources[0]);
  const live = !!(selected && connection?.model);
  const t = (en:string, arabic:string) => ar ? arabic : en;
  const [history, setHistory] = useState<Turn[]>([]);
  const [demo, setDemo] = useState<Turn[] | null>(null);
  const [draft, type] = useState("");
  const [typing, animate] = useState("");
  const [busy, setBusy] = useState(false);
  const [source, select] = useState<number>();
  const task = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const messages = demo ?? history;
  const finance = !!demo?.at(-1)?.updated;
  const prompts = [
    t("Why might the client cancel?", "لماذا قد يلغي العميل العقد؟"),
    t("Draft a short reply to the client.", "اكتب ردًا قصيرًا للعميل."),
  ];
  useEffect(()=>()=>task.current?.abort(),[]);
  useEffect(()=>{
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  },[messages]);

  function stop() {
    task.current?.abort();
    setBusy(false);
    animate("");
    setDemo(null);
    select(undefined);
  }
  async function send() {
    const question = draft.trim();
    if (!question || busy || demo || !live || !connection || !selected) return;
    const controller = new AbortController();
    task.current = controller;
    const item:Turn = {...turn(question,false), source:selected};
    type(""); setBusy(true);
    setHistory([...history,item]);
    try {
      const response = await fetch("/api/playground", {
        method:"POST", signal:controller.signal,
        headers:{"Content-Type":"application/json", "X-CSRF-Token":connection.csrf},
        body:JSON.stringify({question,source:selected,version:connection.version}),
      });
      if (!response.ok) throw new Error();
      const result:PlaygroundResult = await response.json();
      if (!controller.signal.aborted) setHistory([...history,{...item,
        replies:[result.baseline,result.answer ?? t("I couldn’t verify an answer in the selected source.", "لم أتمكن من التحقق من إجابة في المصدر المحدد.")],
        citations:result.citations,
      }]);
    } catch {
      if (!controller.signal.aborted) setHistory([...history,{...item,failed:true}]);
    } finally {
      if (!controller.signal.aborted) { setBusy(false); input.current?.focus(); }
    }
  }
  async function play() {
    const controller = new AbortController();
    task.current = controller;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const pause = (ms:number) => new Promise<void>(resolve=>setTimeout(resolve,ms));
    const script = [
      [prompts[0], t("I need the client’s email or account history to know why.", "أحتاج إلى رسالة العميل أو سجل الحساب لمعرفة السبب."),
        t("The client asked twice about a missing credit. Support promised AED 500 after the outage, but page 2 of the invoice shows AED 0 in credits.", "سأل العميل مرتين عن رصيد مفقود. وعد الدعم بمبلغ ٥٠٠ درهم، لكن الصفحة الثانية من الفاتورة لا تظهر أي رصيد.")],
      [t("Finance just posted an update. What do we owe now?", "أرسلت المالية تحديثًا. كم تبقى الآن؟"),
        t("Can you paste the update and the original balance?", "هل يمكنك مشاركة التحديث والرصيد الأصلي؟"),
        t("Finance confirmed the AED 500 credit. The client’s balance dropped from AED 2,000 to AED 1,500.", "أكدت المالية إضافة ٥٠٠ درهم. انخفض المستحق من ٢٠٠٠ إلى ١٥٠٠ درهم.")],
      [prompts[1], t("Thanks for your patience. We’ll check your account and follow up.", "شكرًا لصبركم. سنراجع حسابكم ونتواصل معكم."),
        t("We’re sorry you had to follow up twice. We’ve applied your AED 500 credit. Your new balance is AED 1,500.", "نعتذر عن اضطراركم للمتابعة مرتين. أضفنا رصيد ٥٠٠ درهم. المبلغ المستحق الآن ١٥٠٠ درهم.")],
    ];
    setBusy(true); setDemo([]); select(undefined);
    for (const [i,[question,left,right]] of script.entries()) {
      for (let n=reduced ? question.length : 1; n<=question.length; n++) {
        if (controller.signal.aborted) return;
        animate(question.slice(0,n)); await pause(34);
      }
      await pause(400);
      if (controller.signal.aborted) return;
      animate("");
      const next = turn(question,i>0);
      setDemo(rows=>[...(rows ?? []), next]);
      await pause(450);
      if (controller.signal.aborted) return;
      setDemo(rows=>[...(rows ?? []).slice(0,-1), {...next,replies:[left,right]}]);
      await pause(2100);
    }
    if (!controller.signal.aborted) setBusy(false);
  }
  return <div className="chat-lab">
    <PageHero title={t("Playground","التجربة")} actions={<>
        {!demo && <button disabled={busy} onClick={()=>{ stop(); setHistory([]); type(""); }}><ArrowCounterClockwise/>{t("Reset","إعادة ضبط")}</button>}
        <button className="tour" disabled={busy&&!demo} onClick={demo ? stop : play}>
          {demo ? <Stop weight="fill"/> : <Play weight="fill"/>}
          {demo ? (busy ? t("Stop demo","إيقاف العرض") : t("Back to chat","العودة للمحادثة")) : t("Play demo","تشغيل العرض")}
        </button>
      </>}>
      <p>{demo ? t("Scripted demo · Your chat is saved in this tab.", "عرض توضيحي · محادثتك محفوظة في هذه الصفحة.") :
        live ? t("Both sides use your organisation’s model. Only Diraya searches the selected source. Each question is checked independently.",
          "يستخدم الجانبان نموذج مؤسستك. تبحث دراية وحدها في المصدر المحدد. يُفحص كل سؤال بشكل مستقل.") :
        connection ? t("Live chat needs a ready model and a connected source you can read.", "تحتاج المحادثة إلى نموذج جاهز ومصدر متصل يمكنك قراءته.") :
        t("Sign in to your organisation for live answers, or try the scripted demo.", "سجّل الدخول إلى مؤسستك للمحادثة أو جرّب العرض التوضيحي.")}</p>
    </PageHero>
    {!demo && live && <div className="chat-sources">
      <small>{t("Search in","البحث في")}</small>
      {connection?.sources.map(id=><button key={id} disabled={busy} aria-pressed={selected===id} onClick={()=>setSelected(id)}>
        <img alt="" width="17" height="17" src={`/logos/${id==="teamsChannels"?"teams":id}.${id==="slack"||id==="gmail"?"png":"svg"}`}/>{names[id]}
      </button>)}
    </div>}
    <div className="compare-head">
      <strong><ChatCircle size={22}/>{t("Without Diraya","بدون دراية")}</strong>
      <strong><img src="/diraya.svg" width="24" height="24" alt=""/>{t("With Diraya","مع دراية")}</strong>
    </div>
    <div className="conversation" ref={log} role="log" aria-live="polite">
      {!messages.length && <div className="chat-empty">
        <h2>{t("Ask once. Compare both answers.","اسأل مرة وقارن الإجابتين.")}</h2>
        {demo ? <p>{t("A client is considering cancelling after a service outage.", "يفكر عميل في إلغاء عقده بعد انقطاع الخدمة.")}</p> :
          live ? <p>{t("Ask about a policy, a decision or a deadline.", "اسأل عن سياسة أو قرار أو موعد نهائي.")}</p> :
          <a className="setup-text" href={connection?.sourcesUrl || `/setup?lang=${ar?"ar":"en"}`}>
            {connection?.sourcesUrl ? t("Manage sources","إدارة المصادر") : t("Go to setup","الانتقال للإعداد")}
          </a>}
      </div>}
      {messages.map((m,i)=><div className="exchange" key={i}>
        <div className="chat-question" dir="auto">{m.question}</div>
        <div className="answers">
          {m.replies.map((reply,side)=><div key={side} className="reply" dir="auto">
            {m.failed ? t("Comparison unavailable. Check your session, source and model settings.", "تعذّرت المقارنة. تحقق من الجلسة والمصدر وإعدادات النموذج.") :
              reply || <span>{t("Thinking…","جارٍ التفكير…")}</span>}
            {side===1 && m.source && <div className="chat-references">
              <small>{names[m.source]}</small>
              {m.citations?.map((c,n)=><a key={n} href={c.url} target="_blank" rel="noopener noreferrer">
                {c.title}{c.page ? t(` · p. ${c.page}`,` · ص ${c.page}`) : ""}{c.version ? " · "+c.version : ""}
              </a>)}
            </div>}
          </div>)}
        </div>
      </div>)}
    </div>
    <form className="composer" onSubmit={e=>{e.preventDefault();void send();}}>
      <textarea rows={2} dir="auto" ref={input} aria-label={t("Your question","سؤالك")} maxLength={1200} readOnly={!!demo || !live}
        placeholder={live || demo ? t("Ask a question…","اطرح سؤالاً…") : t("Live chat unavailable","المحادثة غير متاحة")} value={demo ? typing : draft}
        onChange={e=>type(e.target.value)} onKeyDown={e=>{
          if(e.key==="Enter" && !e.shiftKey && !e.nativeEvent.isComposing){e.preventDefault();void send();}
        }}/>
      <div className="lab-head">
        <small>{demo ? t("Scripted demo","عرض توضيحي") : connection?.model || t("Offline","غير متصل")}</small>
        <button type="submit" aria-label={t("Send","إرسال")} disabled={!live||busy||!!demo||!draft.trim()}><ArrowUp size={20}/></button>
      </div>
    </form>
    {demo && <div className="chat-sources">
      <small>{t("Sample records","سجلات تجريبية")}</small>
      {sampleCase.slice(0,finance?4:3).map((r,i)=><button key={i} aria-pressed={source===i} onClick={()=>select(source===i?undefined:i)}>
        <img alt="" src={`/logos/${r[0]}.svg`} width="17" height="17"/>{r[ar?2:1]}</button>)}
    </div>}
    {demo && source!==undefined && <blockquote>{sampleCase[source][ar?4:3]}</blockquote>}
  </div>;
}
