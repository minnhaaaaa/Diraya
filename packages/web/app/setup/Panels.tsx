import { headers } from "next/headers";
import { setup } from "../api/setup";
import { ArrowUpRight } from "@phosphor-icons/react/dist/ssr";
import type { SetupView } from "../api/setup";
import { Playground } from "./Playground";

type Admin = Extract<SetupView, {state:"admin"}>;

export async function Panels({ panel, admin, ar }: {panel?: string; admin: Admin; ar: boolean}) {
  const t = (en:string, arabic:string) => ar ? arabic : en;
  const settings = "/setup?panel=settings&lang=" + (ar ? "ar" : "en");
  const row = (label:string, value:React.ReactNode) =>
    <div className="console-row"><span>{label}</span><bdi>{value}</bdi></div>;
  const link = (title:string, href:string) =>
    <a className="console-row" href={href}><span>{title}</span><ArrowUpRight aria-hidden /></a>;
  const screen = (title:string, body:React.ReactNode) =>
    <><h1>{title}</h1><div className="console-list">{body}</div></>;
  const provider = admin.provider && {
    cloudflare:"Llama 3.3 · Cloudflare", openai:"OpenAI", grok:"Grok", claude:"Claude", gemini:"Gemini",
  }[admin.provider];
  const none = t("Unavailable", "غير متاح");
  switch(panel) {
    case "playground": {
      const ready = admin.consent && admin.phase === "active" && admin.appReady && admin.workerReady;
      const data = ready ? await setup()?.playground?.(await headers(), admin.version).catch(() => null) : null;
      const sources = data && "sources" in data ? data.sources : [];
      return <Playground key={admin.tenant + "." + admin.version} ar={ar} connection={{
        sources, version: admin.version, csrf: admin.csrf, model: admin.model || provider || "",
        sourcesUrl: ready ? admin.sourcesUrl : undefined,
      }}/>;
    }
    case "team": return screen(t("Team","الفريق"), <>
      {row(t("Teams audience","مستخدمو Teams"), admin.audience === "selected" ? t("Selected employees","موظفون محددون") : t("All active members","كل الأعضاء النشطين"))}
      {row(t("Verified installations","عمليات التثبيت المؤكدة"), admin.installation ? admin.installation.verified + " / " + admin.installation.total : none)}
      {row(t("Shared assignment groups","مجموعات المهام المشتركة"), admin.work?.autoGroups
        ? t("All eligible group chats","كل المحادثات الجماعية المؤهلة") : admin.work?.groups?.length ?? 0)}
      {admin.work?.groups?.map(group => <div className="console-row" key={group.key}>{group.label}</div>)}
      {link(t("Manage work settings","إدارة إعدادات العمل"),settings)}
    </>);
    case "billing": return screen(t("Billing","الفوترة"), <>
      {row(t("AI provider","مزوّد الذكاء الاصطناعي"),provider ?? none)}
      {row(t("Model billing","فوترة النموذج"),admin.provider === "cloudflare" ? t("Free tier","الفئة المجانية") : provider ? t("Billed by provider","عبر المزوّد") : none)}
      {admin.embeddingProvider && row(t("Search billing","فوترة البحث"),admin.embeddingProvider === "gemini" ? "Gemini" : "OpenAI")}
      {row(t("Platform invoices","فواتير المنصة"), t("Unavailable in this workspace","غير متاحة هنا"))}
    </>);
    case "legal": return screen(t("Legal","المستندات القانونية"), <>
      {link(t("Pilot privacy notice","إشعار الخصوصية للتجربة"),"/pilot/privacy")}
      {link(t("Pilot terms","شروط التجربة"),"/pilot/terms")}
    </>);
    case "usage": return screen(t("Usage","الاستخدام"), <>
      {row(t("Model","النموذج"),admin.model || provider || none)}
      {row(t("Token usage","استهلاك الرموز"), t("No usage feed connected","لا يوجد اتصال ببيانات الاستخدام"))}
      {row(t("Approved chats","المحادثات المعتمدة"),admin.work?.personalChats
        ? t("Each employee’s own chats","محادثات كل موظف") : admin.work?.chats?.length ?? 0)}
      {row(t("Teams meetings and attendance","اجتماعات Teams والحضور"),admin.work?.teamsMeetings
        ? t("Employee opt-in required","تتطلب موافقة الموظف") : t("Off","معطّلة"))}
      {row(t("Approved Teams channels","قنوات Teams المعتمدة"),admin.work?.channels?.length ?? 0)}
      {row(t("Approved Slack channels","قنوات Slack المعتمدة"),admin.work?.slack?.length ?? 0)}
      {row(t("Approved GitHub repositories","مستودعات GitHub المعتمدة"),admin.work?.github?.length ?? 0)}
      {row(t("Configured actions","الإجراءات المعدّة"),admin.work?.actions?.length ?? 0)}
      {admin.sourcesUrl && link(t("View source sync","عرض المزامنة"),admin.sourcesUrl)}
    </>);
    case "advanced": return screen(t("Advanced","متقدم"), <>
      {row(t("Tenant ID","معرّف المستأجر"),admin.tenant)}
      {row(t("Settings revision","إصدار الإعدادات"),admin.version)}
      {row(t("Assignment expiry","انتهاء المهام"),admin.retentionDays === "none" ? t("No expiry","دون انتهاء") :
        admin.retentionDays ? t(admin.retentionDays+" days",admin.retentionDays+" يومًا") : none)}
      {link(t("Edit model and retention","تعديل النموذج والاحتفاظ"),settings)}
    </>);
    case "account": return screen(t("Account","الحساب"), <>
      {row(t("Organisation","المؤسسة"),admin.organisation)}
      {row(t("Sign-in provider","مزوّد تسجيل الدخول"),"Microsoft")}
      {link(t("Manage Microsoft account","إدارة حساب Microsoft"),"https://myaccount.microsoft.com/")}
    </>);
    case "security": return screen(t("Security","الأمان"), <>
      {row(t("Current session","الجلسة الحالية"),t("This browser · Microsoft","هذا المتصفح · Microsoft"))}
      {link(t("Manage two-factor authentication","إدارة المصادقة الثنائية"),"https://mysignins.microsoft.com/security-info")}
      {link(t("Review sign-in activity","مراجعة نشاط تسجيل الدخول"),"https://mysignins.microsoft.com/")}
    </>);
    default: return null;
  }
}
