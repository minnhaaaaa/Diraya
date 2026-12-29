"use client";

import { useState } from "react";
import type { Provider, SetupView } from "../api/setup";

type Settings = Pick<Extract<SetupView, { state: "admin" }>,
  "provider" | "embeddingProvider" | "model" | "site" | "audience" | "employees" | "retentionDays" |
  "sites" | "defaults" | "defaultDays" | "canInstall" | "installRequested" | "freeAvailable">;

export function SettingsFields({ saved, arabic }: { saved: Settings; arabic: boolean }) {
  const t = (en: string, ar: string) => arabic ? ar : en;
  const providers: Record<Provider, string> = {
    cloudflare: t("Llama 3.3 · Free tier", "Llama 3.3 · الفئة المجانية"),
    gemini: "Gemini", openai: "OpenAI", claude: "Claude", grok: "Grok",
  };
  const [provider, setProvider] = useState(saved.provider);
  const [embedding, setEmbedding] = useState(saved.embeddingProvider);
  const separateSearch = provider === "claude" || provider === "grok";
  const free = provider === "cloudflare";
  const [site, setSite] = useState(saved.site ?? (saved.sites?.length ? "" : "custom"));
  const [selected, setSelected] = useState(saved.audience === "selected");
  const [install, setInstall] = useState(!!saved.installRequested);
  const [model, setModel] = useState(saved.model ?? "");
  const retention = saved.retentionDays ?? saved.defaultDays;
  const [days, setDays] = useState(retention === "none" ? "" : retention ?? "");
  const [unlimited, setUnlimited] = useState(retention === "none");
  const all = t("All active members, excluding guests", "كل الأعضاء النشطين باستثناء الضيوف");
  const limited = t("Selected employees", "موظفون محددون");
  const forever = t("No expiry", "دون انتهاء");
  const manualSite = site === "custom";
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
      <fieldset>
        <legend>{t("Company AI provider", "مزوّد الذكاء الاصطناعي للمؤسسة")}</legend>
        {saved.provider ? (
          <>
            <input type="hidden" name="provider" value={saved.provider} />
            <strong>{providers[saved.provider]}</strong>
          </>
        ) : (
          <div className="setup-options setup-providers">
            {(Object.keys(providers) as Provider[]).map(id => (id !== "cloudflare" || saved.freeAvailable) && (
              <label className={id === "cloudflare" ? "setup-choice setup-free" : "setup-choice"} key={id}>
                <input type="radio" name="provider" value={id} checked={provider === id} required onChange={() => {
                  setProvider(id);
                  setEmbedding(undefined);
                  setModel(saved.defaults?.[id] ?? "");
                }} />
                <bdi>{providers[id]}</bdi>
              </label>
            ))}
          </div>
        )}
        {free ? <>
          <p>{t("No API key needed. Diraya uses Cloudflare Workers AI for answers (Llama 3.3) and search (BGE-M3). Processing pauses at the shared daily limit. Diraya never switches to a paid model automatically.",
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
              required={!saved.provider} maxLength={2048} aria-describedby="key-hint" />
          </label>
          <p id="key-hint">{saved.provider
            ? t("Leave blank to keep the saved key.", "اتركه فارغًا للاحتفاظ بالمفتاح المحفوظ.")
            : t("Your provider bills your organisation for API usage.", "يحتسب المزوّد التكلفة على مؤسستك حسب استخدام واجهة البرمجة.")}</p>
          {manualModel && modelField}
        </>}
      </fieldset>
      {separateSearch && <fieldset>
        <legend>{t("Search provider", "مزوّد البحث")}</legend>
        <p>{t(
          "Choose an approved provider to process document passages and search queries for embeddings. It bills your organisation separately.",
          "اختر مزوّدًا معتمدًا لمعالجة مقتطفات المستندات واستعلامات البحث وتحويلها إلى متجهات. تُحتسب رسوم هذه الخدمة بشكل منفصل.",
        )}</p>
        {saved.embeddingProvider ? (
          <>
            <input type="hidden" name="embeddingProvider" value={saved.embeddingProvider} />
            <strong>{providers[saved.embeddingProvider]}</strong>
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
            disabled={!embedding} required={!saved.embeddingProvider} maxLength={2048} />
        </label>
        {saved.embeddingProvider && <p>{t("Leave blank to keep the saved key.", "اتركه فارغًا للاحتفاظ بالمفتاح المحفوظ.")}</p>}
      </fieldset>}
      {!saved.site && !!saved.sites?.length && <label>
        {t("SharePoint site", "موقع SharePoint")}
        <select name={manualSite ? undefined : "site"} required value={site} onChange={e => setSite(e.target.value)}>
          <option disabled value="">{t("Choose a site", "اختر موقعًا")}</option>
          {saved.sites.map(({ site, label }) => <option key={site} value={site}>{label} · {site}</option>)}
          <option value="custom">{t("Enter a site URL", "إدخال رابط الموقع")}</option>
        </select>
      </label>}
      {(manualSite || saved.site) && <label>
        {t("SharePoint site URL", "رابط موقع SharePoint")}
        <input type="url" name="site" dir="ltr" required pattern="https://.+" readOnly={!!saved.site}
          defaultValue={saved.site} placeholder="https://…sharepoint.com/sites/…" />
      </label>}
      {saved.site ? <p>{t("Manage indexing and source access in source management.", "يمكنك ضبط الفهرسة وصلاحيات المصادر من إدارة المصادر.")}</p> : (
        <>
          <label className="setup-choice">
            <input type="checkbox" name="index" value="yes" aria-describedby="index-hint" />
            {t("Start indexing permitted PDFs in this library", "بدء فهرسة ملفات PDF المسموح بها في هذه المكتبة")}
          </label>
          <p id="index-hint">{t(
            "Indexing uses your chosen AI quota for the site’s default document library. Each employee’s permissions still apply.",
            "تستخدم الفهرسة حصة الذكاء الاصطناعي التي اخترتها لمعالجة مكتبة المستندات الافتراضية. تبقى صلاحيات كل موظف كما هي.",
          )}</p>
        </>
      )}
      {saved.canInstall && <>
        <label className="setup-choice">
          <input type="checkbox" name="install" value="yes" aria-describedby="install-hint" checked={install}
            onChange={e => setInstall(e.target.checked)} />
          {selected ? t("Install Diraya in Teams for selected employees", "تثبيت دراية في Teams للموظفين المحددين")
            : t("Install Diraya in Teams for all active members", "تثبيت دراية في Teams لكل الأعضاء النشطين")}
        </label>
        <p id="install-hint">{saved.installRequested
          ? t("Turn this off to stop new installations. Existing installations stay in place.",
            "ألغِ التحديد لإيقاف عمليات التثبيت الجديدة. يبقى التطبيق مثبّتًا لمن ثُبّت لديهم.")
          : t("Optional. Select employees in Advanced to limit installation. Guests are excluded.",
            "اختياري. حدّد الموظفين في الإعدادات المتقدمة لحصر التثبيت بهم. يُستثنى الضيوف.")}</p>
      </>}
      {!retention && retentionField}
      <details className="setup-advanced">
        <summary>
          {t("Advanced", "إعدادات متقدمة")}
          <span>
            {selected ? limited : all}
            {retention && <> · {t("Assignment retention", "الاحتفاظ بالمهام")} {unlimited ? forever : t(`${days} days`, `${days} يومًا`)}</>}
            {provider && !free && !manualModel && <> · <bdi>{model}</bdi></>}
          </span>
        </summary>
        <fieldset onChange={() => setInstall(false)}>
          <legend>{t("Who can use Diraya?", "من يمكنه استخدام دراية؟")}</legend>
          {saved.canInstall && <p>{t("After changing the audience, select automatic installation again to approve the new list.",
            "بعد تغيير المستفيدين، حدّد التثبيت التلقائي مجددًا لاعتماد القائمة الجديدة.")}</p>}
          <label className="setup-choice">
            <input type="radio" name="audience" value="all" checked={!selected} onChange={() => setSelected(false)} />
            {all}
          </label>
          <label className="setup-choice">
            <input type="radio" name="audience" value="selected" checked={selected} onChange={() => setSelected(true)} />
            {limited}
          </label>
          <div hidden={!selected}>
            <label>
              {t("Microsoft work sign-in addresses", "عناوين تسجيل الدخول إلى حسابات العمل في Microsoft")}
              <textarea name="employees" dir="ltr" rows={3} autoCapitalize="none" spellCheck={false}
                defaultValue={saved.employees} disabled={!selected} required={selected} aria-describedby="address-hint" />
            </label>
            <p id="address-hint">{t("Up to 25 addresses, separated by commas or new lines.", "حتى 25 عنوانًا، افصل بينها بفاصلة إنجليزية أو اكتب كل عنوان في سطر.")}</p>
          </div>
        </fieldset>
        {provider && !free && !manualModel && modelField}
        {retention && retentionField}
      </details>
    </>
  );
}
