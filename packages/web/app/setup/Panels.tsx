import { headers } from "next/headers";
import { setup } from "../api/setup";
import {
  ArrowUpRight, Brain, Buildings, CalendarBlank, ChatsCircle, CheckCircle, Clock, Cpu, CreditCard, Desktop, FileText,
  Fingerprint, GearSix, Handshake, Lightning, ListChecks, MagnifyingGlass, Receipt, ShieldCheck, SignIn, UserCircle, Users,
} from "@phosphor-icons/react/dist/ssr";
import type { SetupView } from "../api/setup";
import { Playground } from "./Playground";
import { PageHero } from "../admin/PageHero";

type Admin = Extract<SetupView, {state:"admin"}>;

export async function Panels({ panel, admin, ar }: {panel?: string; admin: Admin; ar: boolean}) {
  const t = (en:string, arabic:string) => ar ? arabic : en;
  const settings = "/setup?panel=settings&lang=" + (ar ? "ar" : "en");
  const row = (Icon: typeof Brain | string, label:string, value:React.ReactNode) =>
    <div className="console-row">
      <span className="row-icon">{typeof Icon === "string" ? <img src={"/logos/" + Icon} alt="" width="20" height="20" /> : <Icon aria-hidden />}</span>
      <span>{label}</span><bdi>{value}</bdi>
    </div>;
  const link = (Icon: typeof Brain, title:string, href:string) =>
    <a className="console-row" href={href}><span className="row-icon"><Icon aria-hidden /></span><span>{title}</span><ArrowUpRight aria-hidden /></a>;
  const screen = (title:string, description:string, body:React.ReactNode) =>
    <><PageHero title={title}><p>{description}</p></PageHero><div className="console-list">{body}</div></>;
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
    case "team": return screen(t("Team","الفريق"), t("Who can use Diraya, and where they work together.","من يمكنه استخدام دراية وأين يعمل الفريق معًا."), <>
      {row(Users,t("Teams audience","مستخدمو Teams"), admin.audience === "selected" ? t("Selected employees","موظفون محددون") : t("All active members","كل الأعضاء النشطين"))}
      {row(CheckCircle,t("Verified installations","عمليات التثبيت المؤكدة"), admin.installation ? admin.installation.verified + " / " + admin.installation.total : none)}
      {row(ListChecks,t("Shared assignment groups","مجموعات المهام المشتركة"), admin.work?.autoGroups
        ? t("All eligible group chats","كل المحادثات الجماعية المؤهلة") : admin.work?.groups?.length ?? 0)}
      {admin.work?.groups?.map(group => <div className="console-row" key={group.key}><span className="row-icon"><ChatsCircle aria-hidden /></span><span>{group.label}</span></div>)}
      {link(GearSix,t("Manage work settings","إدارة إعدادات العمل"),settings)}
    </>);
    case "billing": return screen(t("Billing","الفوترة"), t("Who provides the AI, and who sends the bill.","مزوّد الذكاء الاصطناعي والجهة التي تصدر الفاتورة."), <>
      {row(Brain,t("AI provider","مزوّد الذكاء الاصطناعي"),provider ?? none)}
      {row(CreditCard,t("Model billing","فوترة النموذج"),admin.provider === "cloudflare" ? t("Free tier","الفئة المجانية") : provider ? t("Billed by provider","عبر المزوّد") : none)}
      {admin.embeddingProvider && row(MagnifyingGlass,t("Search billing","فوترة البحث"),admin.embeddingProvider === "gemini" ? "Gemini" : "OpenAI")}
      {row(Receipt,t("Platform invoices","فواتير المنصة"), t("Unavailable in this workspace","غير متاحة هنا"))}
    </>);
    case "legal": return screen(t("Legal","المستندات القانونية"), t("How the trial handles information, and the terms of use.","كيف تتعامل التجربة مع المعلومات، وشروط الاستخدام."), <>
      {link(ShieldCheck,t("Pilot privacy notice","إشعار الخصوصية للتجربة"),"/pilot/privacy")}
      {link(Handshake,t("Pilot terms","شروط التجربة"),"/pilot/terms")}
    </>);
    case "usage": return screen(t("Usage","الاستخدام"), t("What Diraya is approved to use in your organisation.","ما يُسمح لدراية باستخدامه في مؤسستك."), <>
      {row(Brain,t("Model","النموذج"),admin.model || provider || none)}
      {row(Cpu,t("Token usage","استهلاك الرموز"), t("No usage feed connected","لا يوجد اتصال ببيانات الاستخدام"))}
      {row(ChatsCircle,t("Approved chats","المحادثات المعتمدة"),admin.work?.personalChats
        ? t("Each employee’s own chats","محادثات كل موظف") : admin.work?.chats?.length ?? 0)}
      {row(CalendarBlank,t("Teams meetings and attendance","اجتماعات Teams والحضور"),admin.work?.teamsMeetings
        ? t("Employee opt-in required","تتطلب موافقة الموظف") : t("Off","معطّلة"))}
      {row("teams.svg",t("Approved Teams channels","قنوات Teams المعتمدة"),admin.work?.channels?.length ?? 0)}
      {row("slack.png",t("Approved Slack channels","قنوات Slack المعتمدة"),admin.work?.slack?.length ?? 0)}
      {row("github.svg",t("Approved GitHub repositories","مستودعات GitHub المعتمدة"),admin.work?.github?.length ?? 0)}
      {row(Lightning,t("Configured actions","الإجراءات المعدّة"),admin.work?.actions?.length ?? 0)}
      {admin.sourcesUrl && link(FileText,t("View source sync","عرض المزامنة"),admin.sourcesUrl)}
    </>);
    case "advanced": return screen(t("Advanced","متقدم"), t("Technical details for your IT team.","تفاصيل فنية لفريق تقنية المعلومات."), <>
      {row(Fingerprint,t("Tenant ID","معرّف المستأجر"),admin.tenant)}
      {row(GearSix,t("Settings revision","إصدار الإعدادات"),admin.version)}
      {row(Clock,t("Assignment expiry","انتهاء المهام"),admin.retentionDays === "none" ? t("No expiry","دون انتهاء") :
        admin.retentionDays ? t(admin.retentionDays+" days",admin.retentionDays+" يومًا") : none)}
      {link(GearSix,t("Edit model and retention","تعديل النموذج والاحتفاظ"),settings)}
    </>);
    case "account": return screen(t("Account","الحساب"), t("The organisation and sign-in you’re using.","المؤسسة وطريقة تسجيل الدخول التي تستخدمها."), <>
      {row(Buildings,t("Organisation","المؤسسة"),admin.organisation)}
      {row(SignIn,t("Sign-in provider","مزوّد تسجيل الدخول"),"Microsoft")}
      {link(UserCircle,t("Manage Microsoft account","إدارة حساب Microsoft"),"https://myaccount.microsoft.com/")}
    </>);
    case "security": return screen(t("Security","الأمان"), t("Your session and Microsoft sign-in protection.","جلستك وحماية تسجيل الدخول في Microsoft."), <>
      {row(Desktop,t("Current session","الجلسة الحالية"),t("This browser · Microsoft","هذا المتصفح · Microsoft"))}
      {link(ShieldCheck,t("Manage two-factor authentication","إدارة المصادقة الثنائية"),"https://mysignins.microsoft.com/security-info")}
      {link(FileText,t("Review sign-in activity","مراجعة نشاط تسجيل الدخول"),"https://mysignins.microsoft.com/")}
    </>);
    default: return null;
  }
}
