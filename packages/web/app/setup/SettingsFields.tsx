"use client";

import { useState } from "react";
import type { SetupView } from "../api/setup";

type Settings = Pick<Extract<SetupView, { state: "admin" }>,
  "provider" | "model" | "site" | "audience" | "employees" | "retentionDays" | "sites" | "defaults" | "defaultDays">;

export function SettingsFields({ saved, arabic }: { saved: Settings; arabic: boolean }) {
  const t = (en: string, ar: string) => arabic ? ar : en;
  const [provider, setProvider] = useState(saved.provider);
  const [site, setSite] = useState(saved.site ?? (saved.sites?.length ? "" : "custom"));
  const [selected, setSelected] = useState(saved.audience === "selected");
  const [model, setModel] = useState(saved.model ?? "");
  const retention = saved.retentionDays ?? saved.defaultDays;
  const [days, setDays] = useState(retention === "none" ? "" : retention ?? "");
  const [unlimited, setUnlimited] = useState(retention === "none");
  const all = t("All active members, excluding guests", "كل الأعضاء النشطين باستثناء الضيوف");
  const limited = t("Selected employees", "موظفون محددون");
  const forever = t("No expiry", "دون انتهاء");
  const manualSite = site === "custom";
  const manualModel = provider && !saved.model && !saved.defaults?.[provider];
  const modelField = (
    <label>
      {t("Model ID", "معرّف النموذج")}
      <input name="model" dir="ltr" required value={model} onChange={e => setModel(e.target.value)}
        maxLength={128} pattern={provider === "gemini" ? "gemini-[A-Za-z0-9._\\-]+" : "[A-Za-z0-9][A-Za-z0-9._\\-]*"}
        title={provider === "gemini" ? t("Start with gemini- and omit models/.", "ابدأ بـ gemini- واحذف البادئة models/.")
          : t("Use letters, numbers, dots, underscores or hyphens.", "استخدم أحرفًا لاتينية وأرقامًا ونقاطًا وشرطات فقط.")}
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
            <strong>{saved.provider === "gemini" ? "Gemini" : "OpenAI"}</strong>
          </>
        ) : (
          <div className="setup-options">
            {(["gemini", "openai"] as const).map(id => (
              <label className="setup-choice" key={id}>
                <input type="radio" name="provider" value={id} checked={provider === id} required onChange={() => {
                  setProvider(id);
                  setModel(saved.defaults?.[id] ?? "");
                }} />
                {id === "gemini" ? "Gemini" : "OpenAI"}
              </label>
            ))}
          </div>
        )}
        <label>
          {t("API key", "مفتاح واجهة البرمجة")}
          <input key={provider} name="apiKey" type="password" dir="ltr" autoComplete="new-password"
            disabled={!provider} required={!saved.provider} maxLength={2048} aria-describedby="key-hint" />
        </label>
        <p id="key-hint">{saved.provider
          ? t("Leave blank to keep the saved key.", "اتركه فارغًا للاحتفاظ بالمفتاح المحفوظ.")
          : t("Your provider bills your organisation for API usage.", "يحتسب المزوّد التكلفة على مؤسستك حسب استخدام واجهة البرمجة.")}</p>
        {manualModel && modelField}
      </fieldset>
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
            "Optional. Uses your company’s API account for the site’s default document library. Each employee’s permissions still apply.",
            "اختياري. تستخدم الفهرسة حساب واجهة البرمجة للمؤسسة لمعالجة مكتبة المستندات الافتراضية. تبقى صلاحيات كل موظف كما هي.",
          )}</p>
        </>
      )}
      {!retention && retentionField}
      <details className="setup-advanced">
        <summary>
          {t("Advanced", "إعدادات متقدمة")}
          <span>
            {selected ? limited : all}
            {retention && <> · {t("Assignment retention", "الاحتفاظ بالمهام")} {unlimited ? forever : t(`${days} days`, `${days} يومًا`)}</>}
            {provider && !manualModel && <> · <bdi>{model}</bdi></>}
          </span>
        </summary>
        <fieldset>
          <legend>{t("Who can use Diraya?", "من يمكنه استخدام دراية؟")}</legend>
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
        {provider && !manualModel && modelField}
        {retention && retentionField}
      </details>
    </>
  );
}
