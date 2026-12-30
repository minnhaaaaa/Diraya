"use client";

import { useEffect, useRef, useState } from "react";
import type { Provider, SetupView } from "../api/setup";
import { WorkFields } from "./WorkFields";

type Settings = Pick<Extract<SetupView, { state: "admin" }>,
  "provider" | "embeddingProvider" | "model" | "site" | "retentionDays" |
  "sites" | "defaults" | "defaultDays" | "freeAvailable" | "work" | "workFeatures">;

export function SettingsFields({ saved, arabic }: { saved: Settings; arabic: boolean }) {
  const t = (en: string, ar: string) => arabic ? ar : en;
  const providers: Record<Provider, string> = {
    cloudflare: t("Llama 3.3 · Free tier", "Llama 3.3 · الفئة المجانية"),
    gemini: "Gemini", openai: "OpenAI", claude: "Claude", grok: "Grok",
  };
  const [provider, setProvider] = useState<Provider | undefined>(saved.provider ?? (saved.freeAvailable ? "cloudflare" : undefined));
  const [embedding, setEmbedding] = useState(saved.embeddingProvider);
  const separateSearch = provider === "claude" || provider === "grok";
  const free = provider === "cloudflare";
  const [site, setSite] = useState(saved.site ?? "");
  const [model, setModel] = useState(saved.model ?? "");
  const retention = saved.retentionDays ?? saved.defaultDays;
  const [days, setDays] = useState(retention === "none" ? "" : retention ?? "");
  const [unlimited, setUnlimited] = useState(retention === "none");
  const keyHint = t("Leave blank to keep the saved key.", "اتركه فارغًا للاحتفاظ بالمفتاح المحفوظ.");
  const manualModel = provider && !free && !saved.model && !saved.defaults?.[provider];
  const modelField = (
    <label>
      {t("Model ID", "معرّف النموذج")}
      <input name="model" dir="ltr" required value={model} onChange={e => setModel(e.target.value)}
        maxLength={128} pattern={provider === "openai" ? "[A-Za-z0-9][A-Za-z0-9._\\-]*" : provider + "-[A-Za-z0-9._\\-]+"}
        title={provider === "openai" ? t("Use letters, numbers, dots, underscores or hyphens.", "استخدم أحرفًا لاتينية وأرقامًا ونقاطًا وشرطات فقط.")
          : t("Start with " + provider + "- and omit models/.", "ابدأ بـ " + provider + "- واحذف البادئة models/.")}
        autoCapitalize="none" spellCheck={false} />
    </label>
  );
  const retentionField = (
    <>
      <label>
        {t("Days before assignments expire", "عدد الأيام قبل انتهاء صلاحية المهام")}
        <input name="retentionDays" type="number" min={1} max={99999} required={!unlimited} disabled={unlimited}
          value={days} onChange={e => setDays(e.target.value)} />
      </label>
      <label className="setup-choice">
        <input type="checkbox" name="retentionDays" value="none" checked={unlimited} onChange={e => setUnlimited(e.target.checked)} />
        {t("Keep assignments without an expiry date", "الاحتفاظ بالمهام دون تاريخ انتهاء")}
      </label>
    </>
  );

  return (
    <>
      <div className="setup-keys">
        <fieldset>
          {saved.provider ? <>
            <legend>{providers[saved.provider]}</legend>
            <input type="hidden" name="provider" value={saved.provider} />
          </> : (
            <label>
              {t("AI provider", "مزوّد الذكاء الاصطناعي")}
              <select name="provider" required value={provider ?? ""} onChange={e => {
                const next = e.target.value as Provider;
                setProvider(next);
                setEmbedding(undefined);
                setModel(saved.defaults?.[next] ?? "");
              }}>
                {!saved.freeAvailable && <option value="" disabled>{t("Choose a provider", "اختر مزوّدًا")}</option>}
                {saved.freeAvailable && <option value="cloudflare">{t("Llama 3.3 · Free (default)", "Llama 3.3 · مجاني (افتراضي)")}</option>}
                <optgroup label={t("Paid · Your API key", "مدفوع · مفتاحك الخاص")}>
                  {(["gemini", "openai", "claude", "grok"] as const).map(id =>
                    <option key={id} value={id}>{providers[id]}</option>)}
                </optgroup>
              </select>
            </label>
          )}
          {free ? <>
            <p>{t("No API key needed. Cloudflare runs Llama 3.3 and BGE-M3 search up to a shared daily limit. Diraya never switches to a paid model automatically.",
              "لا تحتاج إلى مفتاح واجهة برمجة. يستخدم دراية Cloudflare Workers AI للإجابات (Llama 3.3) والبحث (BGE-M3). تتوقف المعالجة عند بلوغ الحد اليومي المشترك، ولا يتحوّل دراية تلقائيًا إلى نموذج مدفوع.")}</p>
            {!saved.provider && <label className="setup-choice">
              <input type="checkbox" name="approveFree" value="yes" required />
              {t("I approve sending authorised source text and questions to Cloudflare Workers AI.",
                "أوافق على إرسال نصوص المصادر المصرّح بها والأسئلة إلى Cloudflare Workers AI.")}
            </label>}
          </> : provider && <>
            <label>
              {t("API key", "مفتاح واجهة البرمجة")}
              <input key={provider} name="apiKey" type="password" dir="ltr" autoComplete="new-password"
                required={!saved.provider} maxLength={2048} placeholder={saved.provider ? keyHint : undefined} />
            </label>
            {!saved.provider && <p>{t("Your provider bills your organisation for API usage.", "يحتسب المزوّد التكلفة على مؤسستك حسب استخدام واجهة البرمجة.")}</p>}
            {manualModel && modelField}
          </>}
        </fieldset>
        {separateSearch && <fieldset>
          <legend>{saved.embeddingProvider ? providers[saved.embeddingProvider] : t("Search provider", "مزوّد البحث")}</legend>
          {!saved.embeddingProvider && <p>{t(
            "This provider processes document text and searches. It bills your organisation separately.",
            "اختر مزوّدًا معتمدًا لمعالجة مقتطفات المستندات واستعلامات البحث وتحويلها إلى متجهات. تُحتسب رسوم هذه الخدمة بشكل منفصل.",
          )}</p>}
          {saved.embeddingProvider ? (
            <>
              <input type="hidden" name="embeddingProvider" value={saved.embeddingProvider} />
            </>
          ) : (
            <div className="setup-options">
              {(["gemini", "openai"] as const).map(id => (
                <label className="setup-choice" key={id}>
                  <input type="radio" name="embeddingProvider" value={id} checked={embedding === id}
                    required onChange={() => setEmbedding(id)} />
                  {providers[id]}
                </label>
              ))}
            </div>
          )}
          <label>
            {t("Search API key", "مفتاح واجهة برمجة البحث")}
            <input key={embedding} name="embeddingApiKey" type="password" dir="ltr" autoComplete="new-password"
              disabled={!embedding} required={!saved.embeddingProvider} maxLength={2048}
              placeholder={saved.embeddingProvider ? keyHint : undefined} />
          </label>
        </fieldset>}
      </div>
      {saved.site ? <input type="hidden" name="site" value={saved.site} /> : <>
      <label>
        {t("SharePoint site URL", "رابط موقع SharePoint")}
        <input type="url" name="site" dir="ltr" required pattern="https://.+"
          value={site} onChange={e => setSite(e.target.value)} placeholder="https://…sharepoint.com/sites/…" />
      </label>
      {!!saved.sites?.length && <div className="setup-sites">
        {saved.sites.map(option => <button key={option.site} type="button" className="setup-text"
          title={option.site} onClick={() => setSite(option.site)}>{option.label}</button>)}
      </div>}
          <label className="setup-choice">
            <input type="checkbox" name="index" value="yes" aria-describedby="index-hint" />
            {t("Start indexing permitted PDFs in this library", "بدء فهرسة ملفات PDF المسموح بها في هذه المكتبة")}
          </label>
          <p id="index-hint">{t(
            "Indexing uses your chosen AI quota for the site’s default document library. Each employee’s permissions still apply.",
            "تستخدم الفهرسة حصة الذكاء الاصطناعي التي اخترتها لمعالجة مكتبة المستندات الافتراضية. تبقى صلاحيات كل موظف كما هي.",
          )}</p>
      </>}
      <div className="setup-access">
        {provider && !free && !manualModel && modelField}
        <div>{retentionField}</div>
      </div>
      {saved.workFeatures && <WorkFields saved={saved.work ?? (saved.provider ? {} : { autoGroups: true })}
        features={saved.workFeatures} arabic={arabic} />}
    </>
  );
}

export function SaveSettingsButton({ arabic, children }: { arabic: boolean; children: React.ReactNode }) {
  const button = useRef<HTMLButtonElement>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const form = button.current?.form;
    if (!form) return;
    function submit(event: SubmitEvent) {
      if (!event.defaultPrevented) setSaving(true);
    }
    const restore = () => setSaving(false);
    form.addEventListener("submit", submit);
    window.addEventListener("pageshow", restore);
    return () => {
      form.removeEventListener("submit", submit);
      window.removeEventListener("pageshow", restore);
    };
  }, []);
  return <button ref={button} type="submit" className="setup-primary" disabled={saving} aria-live="polite">
    {saving ? (arabic ? "جارٍ التحقق من الإعدادات…" : "Checking settings…") : children}
  </button>;
}
