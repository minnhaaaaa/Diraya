import { Check } from "@phosphor-icons/react/dist/ssr";
import type { SetupView } from "../api/setup";

type Admin = Extract<SetupView, { state: "admin" }>;

/** Sources the administrator has approved. Employees and source managers still enable them separately. */
function sourceCards({ work = {}, workFeatures: available, site }: Admin, ar: boolean) {
  const t = (en: string, arabic: string) => ar ? arabic : en;
  const card = (name: string, logo: string, detail: string, approved: boolean, supported = true) =>
    ({ name, logo, detail, state: approved ? supported ? "approved" : "setup" : "off" });
  const mail = t("Each person’s own mail", "البريد الخاص بكل موظف");
  return [
    card("Teams", "teams.svg", t("Chats and channels", "المحادثات والقنوات"),
      !!(work.personalChats || work.teamsMeetings || work.chats?.length || work.channels?.length),
      !available || !!((work.personalChats || work.chats?.length) && available.chats
        || work.channels?.length && available.channels || work.teamsMeetings && available.teamsMeetings)),
    card("Outlook", "outlook.svg", mail, !!work.outlook, available?.outlook),
    card("SharePoint", "sharepoint.svg", t("Company files library", "مكتبة ملفات الشركة"), !!site),
    card("GitHub", "github.svg", t("Chosen repositories", "مستودعات مختارة"), !!work.github?.length, available?.github),
    card("Slack", "slack.png", t("Public channels", "القنوات العامة"), !!work.slack?.length, available?.slack),
    card("Gmail", "gmail.png", mail, !!work.gmail, available?.gmail),
  ];
}

export function Overview({ admin, ar }: { admin: Admin; ar: boolean }) {
  const t = (en: string, arabic: string) => ar ? arabic : en;
  const panel = (id: string) => `/setup?lang=${ar ? "ar" : "en"}&panel=${id}`;
  const sources = sourceCards(admin, ar);
  const approved = sources.filter(source => source.state === "approved").length;
  const installation = admin.installRequested ? admin.installation : undefined;
  const labels: Record<string, string> = {
    approved: t("Approved", "معتمد"), setup: t("Needs setup", "يحتاج إلى إعداد"), off: t("Off", "متوقف"),
  };
  const figures: [number, number, string][] = [
    [approved, sources.length, t("sources approved", "مصادر معتمدة")],
    [Number(admin.appReady) + Number(admin.workerReady), 2, t("services working", "خدمات تعمل")],
  ];
  if (installation) figures.unshift([installation.verified, installation.total, t("people have Diraya in Teams", "لديهم دراية في Teams")]);
  const steps: [string, string, boolean][] = [
    [t("Connect Microsoft 365", "ربط Microsoft 365"), t("Connected", "تم الربط"), admin.consent],
    [t("Choose your sources", "اختيار المصادر"), t(`${approved} approved`, `المعتمدة: ${approved}`), approved > 0],
    [t("Add Diraya to Teams", "إضافة دراية إلى Teams"), installation
      ? t(`${installation.verified} people so far`, `عدد الموظفين حتى الآن: ${installation.verified}`)
      : t("See the steps below", "راجع الخطوات أدناه"), installation?.state === "complete"],
  ];
  return (
    <>
      <div className="overview-hero">
        <img className="overview-mark" src="/diraya.svg" alt="" />
        <h1>{t("Diraya is running", "دراية تعمل الآن")}</h1>
        <p>{t("People can ask questions in Teams and get answers with links to the original.",
          "يمكن للموظفين طرح الأسئلة في Teams والحصول على إجابات مع روابط المصادر الأصلية.")}</p>
        <div className="overview-actions">
          <a href={panel("playground")}>{t("Ask a test question", "اطرح سؤالًا تجريبيًا")}</a>
          <a href={panel("team")}>{t("View team", "عرض الفريق")}</a>
        </div>
        <dl>
          {figures.map(([value, total, label]) => <div key={label}>
            <dt>{label}</dt>
            <dd><b>{value}</b><small>{t("of", "من")}&nbsp;{total}</small></dd>
          </div>)}
        </dl>
      </div>
      <div className="overview-columns">
        <div>
          <div className="overview-head">
            <h2>{t("Sources", "المصادر")}</h2>
            {admin.sourcesUrl && <a href={admin.sourcesUrl}>{t("Manage sources", "إدارة المصادر")}</a>}
          </div>
          <ul className="overview-sources">
            {sources.map(source => <li key={source.name} data-state={source.state}>
              <span className="overview-logo"><img src={"/logos/" + source.logo} alt="" width="28" height="28" /></span>
              <small>{labels[source.state]}</small>
              <strong><bdi>{source.name}</bdi></strong>
              <p>{source.detail}</p>
            </li>)}
          </ul>
          {admin.sourcesUrl && admin.indexRequested && <a className="overview-note" href={admin.sourcesUrl}>{t("Check source sync", "التحقّق من المزامنة")}</a>}
        </div>
        <div>
          <div className="overview-head"><h2>{t("Getting started", "خطوات البداية")}</h2></div>
          <ol className="overview-steps">
            {steps.map(([title, detail, done], i) => <li key={title} data-done={done}>
              <span>{done ? <Check weight="bold" role="img" aria-label={t("Done", "تم")} /> : i + 1}</span>
              <div><strong>{title}</strong><p>{detail}</p></div>
            </li>)}
            <li>
              <span>4</span>
              <div>
                <strong>{t("Ask a first question", "طرح أول سؤال")}</strong>
                <p>{t("Check that the answer links to the right file", "تأكد من أن الإجابة ترتبط بالملف الصحيح")}</p>
                <a href={panel("playground")}>{t("Try it now", "جرّب الآن")}</a>
              </div>
            </li>
          </ol>
        </div>
      </div>
    </>
  );
}
