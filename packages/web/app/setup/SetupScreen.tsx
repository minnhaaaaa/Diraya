import type { SetupView } from "../api/setup";
import { SettingsFields } from "./SettingsFields";
import { RefreshProgress } from "./RefreshProgress";

type Admin = Extract<SetupView, { state: "admin" }>;
type Language = "en" | "ar";

function PermissionNotice({ lang }: { lang: Language }) {
  return <p>{lang === "ar"
    ? "يطلب دراية إذنًا بقراءة جميع مواقع SharePoint وملفات تعريف المستخدمين للتحقق من العضوية. تُفهرس المكتبة التي تفعّلها فقط. يتطلب التثبيت التلقائي إذنًا بقراءة كتالوج التطبيقات وتثبيت دراية نفسه في Teams."
    : "Diraya requests permission to read all SharePoint sites and user profiles. Only your chosen library is indexed. Automatic installation also requires permission to read the app catalogue and install Diraya itself in Teams."}</p>;
}

function SetupAction({ admin, lang, action, children }: {
  admin: Admin;
  lang: Language;
  action: "consent" | "save" | "logout" | "retry";
  children: React.ReactNode;
}) {
  return (
    <form method="post" action="/setup/settings">
      <input type="hidden" name="csrf" value={admin.csrf} />
      <input type="hidden" name="version" value={admin.version} />
      <input type="hidden" name="action" value={action} />
      <input type="hidden" name="lang" value={lang} />
      {children}
    </form>
  );
}

function errorMessage(code: string, ar: boolean) {
  const messages = new Map([
    ["auth", ["We couldn’t verify your sign-in. Sign in again with your Microsoft work account.", "تعذّر التحقق من تسجيل الدخول. أعد تسجيل الدخول بحساب العمل في Microsoft."]],
    ["denied", ["Use a work account with the Global Administrator role in your organisation.", "استخدم حساب عمل يحمل دور المسؤول العام في مؤسستك."]],
    ["consent", ["We couldn’t confirm Microsoft permissions. Review the request and try again.", "تعذّر تأكيد أذونات Microsoft. راجع الطلب وحاول مجددًا."]],
    ["stale", ["These settings changed while you were editing. Review the latest version below before saving again.", "تغيّرت الإعدادات أثناء التعديل. راجع أحدث نسخة أدناه قبل الحفظ مجددًا."]],
    ["invalid", ["Check the required fields, then save again.", "تحقّق من الحقول المطلوبة، ثم احفظ الإعدادات مجددًا."]],
    ["library", ["Check the SharePoint site URL and access to its default document library.", "تحقّق من رابط موقع SharePoint وصلاحية الوصول إلى مكتبة المستندات الافتراضية."]],
    ["employees", ["Check that each address is an active member’s Microsoft sign-in address in this organisation.", "تأكد من أن كل عنوان هو عنوان تسجيل الدخول لعضو نشط في هذه المؤسسة."]],
    ["provider", ["Check the provider, model ID and API key. Enter the key again before saving.", "تحقّق من المزوّد ومعرّف النموذج ومفتاح واجهة البرمجة. أعد إدخال المفتاح قبل الحفظ."]],
    ["free", ["Check that the free tier is available and approve Cloudflare processing before saving.", "تأكّد من توفّر الفئة المجانية ووافق على معالجة البيانات عبر Cloudflare قبل الحفظ."]],
    ["embedding", ["Check the search provider and its API key, then try saving again.", "تحقّق من مزوّد البحث ومفتاح واجهة البرمجة الخاص به، ثم حاول الحفظ مجددًا."]],
    ["install", ["Check that Diraya is approved in Teams and Microsoft permissions are current, then try again.", "تأكّد من اعتماد دراية في Teams وسريان أذونات Microsoft، ثم حاول مجددًا."]],
    ["unavailable", ["Setup is temporarily unavailable. Try again later.", "الإعداد غير متاح حاليًا. حاول مجددًا لاحقًا."]],
    ["capacity", ["Diraya can’t accept another organisation right now. Save again later to retry.", "لا تتوفر سعة لمؤسسة أخرى حاليًا. أعد الحفظ لاحقًا للمحاولة مجددًا."]],
  ]);
  return messages.get(code)?.[ar ? 1 : 0];
}

function TeamsInstallation({ admin, lang }: { admin: Admin; lang: Language }) {
  const t = (en: string, ar: string) => lang === "ar" ? ar : en;
  const status = admin.installRequested ? admin.installation : undefined;
  if (!status) return (
    <>
      <h2>{t("Install Diraya in Teams", "تثبيت دراية في Teams")}</h2>
      <p>{admin.canInstall
        ? t("Enable automatic installation in your settings, or install Diraya through the Teams admin centre.",
          "فعّل التثبيت التلقائي في الإعدادات أو ثبّت دراية من مركز إدارة Teams.")
        : t("Have a Teams administrator approve and install the app for the selected employees. Test access with an employee account.",
          "اطلب من مسؤول Teams الموافقة على التطبيق وتثبيته للموظفين المحددين. اختبر الوصول باستخدام حساب موظف.")}</p>
    </>
  );
  const running = status.state === "running" || status.state === "pending";
  return (
    <>
      <h2>{t("Teams installation", "التثبيت في Teams")}</h2>
      {running && <RefreshProgress />}
      <div aria-live="polite">
        <p>{status.state === "pending" ? t("Waiting to start", "بانتظار البدء")
          : status.state === "running" ? t("Installing and checking each account in Teams", "جارٍ التثبيت والتحقق من كل حساب في Teams")
          : status.state === "attention" ? t("Check app approval and permissions in Teams before retrying.", "تحقّق من اعتماد التطبيق والأذونات في Teams قبل إعادة المحاولة.")
          : t("Checks finished. Test access with an employee account.", "اكتمل التحقّق. اختبر الوصول باستخدام حساب موظف.")}</p>
        <dl className="setup-health setup-install">
          <div><dt>{t("Verified installations", "عمليات التثبيت المؤكدة")}</dt><dd>{status.verified} {t("of", "من")} {status.total}</dd></div>
          <div><dt>{t("Pending", "قيد الانتظار")}</dt><dd>{status.pending}</dd></div>
          <div><dt>{t("Skipped", "تم تخطّيها")}</dt><dd>{status.skipped}</dd></div>
          <div><dt>{t("Failed", "تعذّرت")}</dt><dd>{status.failed}</dd></div>
        </dl>
      </div>
      {status.state === "attention" && admin.canInstall && (
        <SetupAction admin={admin} lang={lang} action="retry">
          <button type="submit" className="setup-primary">{t("Retry installation", "إعادة محاولة التثبيت")}</button>
        </SetupAction>
      )}
    </>
  );
}

function AdminSetup({ admin, lang, editing }: { admin: Admin; lang: Language; editing: boolean }) {
  const t = (en: string, ar: string) => lang === "ar" ? ar : en;
  const { consent, phase, reason, appReady, workerReady, sourcesUrl } = admin;
  const { provider, model, site, audience, employees, retentionDays, sites, defaults, defaultDays } = admin;
  const { embeddingProvider, canInstall, installRequested, freeAvailable } = admin;
  const ready = phase === "active" && appReady && workerReady;
  const settings = (
    <SetupAction admin={admin} lang={lang} action="save">
      <SettingsFields saved={{ provider, embeddingProvider, model, site, audience, employees, retentionDays,
        sites, defaults, defaultDays, canInstall, installRequested, freeAvailable }} arabic={lang === "ar"} />
      {!provider && <p>{t("Saving locks your provider choices and SharePoint site.", "بعد الحفظ لن تتمكن من تغيير المزوّدين وموقع SharePoint هنا.")}</p>}
      <button type="submit" className="setup-primary">
        {phase === "failed" ? t("Save and retry", "حفظ وإعادة المحاولة") :
          ready ? t("Save changes", "حفظ التغييرات") : t("Save and start setup", "حفظ وبدء الإعداد")}
      </button>
    </SetupAction>
  );
  const reconnect = (
    <SetupAction admin={admin} lang={lang} action="consent">
      <button type="submit" className={consent ? "setup-text" : "setup-primary"}>
        {consent ? t("Reconnect Microsoft 365", "إعادة ربط Microsoft 365") : t("Review permissions in Microsoft", "مراجعة الأذونات في Microsoft")}
      </button>
    </SetupAction>
  );
  if (!consent) return (
    <>
      <h1>{t("Connect Microsoft 365", "ربط Microsoft 365")}</h1>
      <PermissionNotice lang={lang} />
      {reconnect}
    </>
  );
  if (ready) return (
    <>
      <h1>{t("Organisation rollout", "النشر في المؤسسة")}</h1>
      <p>{t("The application and background worker are running.", "يعمل التطبيق وخدمة الخلفية الآن.")}</p>
      <TeamsInstallation admin={admin} lang={lang} />
      <a className="setup-text" href="https://admin.teams.microsoft.com/policies/manage-apps/" target="_blank"
        rel="noopener noreferrer" title={t("Opens in a new tab", "يفتح في علامة تبويب جديدة")}>
        {t("Open Teams admin centre", "فتح مركز إدارة Teams")} <span aria-hidden="true">↗</span>
      </a>
      <h2>{admin.indexRequested ? t("Check source sync", "التحقّق من المزامنة") : t("Enable knowledge sources", "تفعيل مصادر المعرفة")}</h2>
      <p>{admin.indexRequested
        ? t("You requested PDF indexing. Check the library’s sync status in source management.", "طلبت فهرسة ملفات PDF. تحقّق من حالة مزامنة المكتبة في إدارة المصادر.")
        : t("Choose the sources to enable and check the sync status.", "اختر المصادر التي تريد تفعيلها وتحقّق من حالة المزامنة.")}</p>
      {sourcesUrl && <a className="setup-primary" href={sourcesUrl}>{t("Manage sources", "إدارة المصادر")}</a>}
      <details id="setup-edit" open={editing}>
        <summary>{t("Review or edit settings", "مراجعة الإعدادات أو تعديلها")}</summary>
        {settings}
      </details>
      {reconnect}
    </>
  );
  if (phase === "queued" || phase === "provisioning" || phase === "active") return (
    <>
      <h1>{phase === "queued" ? t("Setup queued", "الإعداد في قائمة الانتظار") : t("Preparing Diraya", "جارٍ تجهيز دراية")}</h1>
      <RefreshProgress />
      <p>{t("Your settings are saved. This page updates every 15 seconds. You can also return later with the same Microsoft account.", "حُفظت الإعدادات. تتحدّث هذه الصفحة كل 15 ثانية. يمكنك العودة لاحقًا بحساب Microsoft نفسه.")}</p>
      <dl className="setup-health">
        <div><dt>{t("Application", "التطبيق")}</dt><dd>{appReady ? t("Ready", "جاهز") : t("Pending", "قيد الانتظار")}</dd></div>
        <div><dt>{t("Background worker", "خدمة الخلفية")}</dt><dd>{workerReady ? t("Ready", "جاهزة") : t("Pending", "قيد الانتظار")}</dd></div>
      </dl>
      <a className="setup-primary" href={`/setup?lang=${lang}`}>{t("Refresh status", "تحديث الحالة")}</a>
    </>
  );
  return (
    <>
      <h1>{t("Organisation settings", "إعدادات المؤسسة")}</h1>
      {phase === "failed" && <p role="alert">{reason === "capacity"
        ? t("There’s no capacity for another organisation right now. Save again later to retry.", "لا توجد سعة لمؤسسة أخرى حاليًا. أعد الحفظ لاحقًا للمحاولة مجددًا.")
        : reason === "start"
          ? t("Diraya couldn’t start all services. Review your settings and save to retry.", "تعذّر تشغيل جميع الخدمات. راجع الإعدادات واحفظها لإعادة المحاولة.")
          : t("We couldn’t finish setting up the organisation. Review your settings and save to retry.", "تعذّر إنهاء إعداد المؤسسة. راجع الإعدادات واحفظها لإعادة المحاولة.")}</p>}
      {settings}
      {reconnect}
    </>
  );
}

export function SetupScreen({ view, lang, result }: { view?: SetupView; lang: Language; result: string }) {
  const ar = lang === "ar";
  const t = (en: string, arabic: string) => ar ? arabic : en;
  const admin = view?.state === "admin" ? view : undefined;
  const error = view && errorMessage(result, ar);
  const steps = [
    t("Connect Microsoft 365", "ربط Microsoft 365"),
    t("Choose AI and SharePoint", "اختيار المزوّد وموقع SharePoint"),
    t("Roll out in Teams", "النشر في Teams"),
  ];
  const current = !admin?.consent ? 0 :
    admin.phase === "active" && admin.appReady && admin.workerReady ? 2 : 1;

  return (
    <main className="diraya-setup" lang={lang} dir={ar ? "rtl" : "ltr"}>
      <aside>
        <a className="setup-logo" href="/" dir="ltr">
          <img src="/diraya.svg" width="48" height="48" alt="دراية" /> Diraya
        </a>
        <ol aria-label={t("Setup progress", "تقدّم الإعداد")}>
          {steps.map((step, i) => (
            <li key={step} aria-current={i === current && view ? "step" : undefined}>
              <span aria-hidden="true">{i < current ? "✓" : i + 1}</span>
              {step}
            </li>
          ))}
        </ol>
      </aside>
      <section>
        <div className="setup-top">
          {admin && <div className="setup-identity">
            <strong><bdi>{admin.organisation}</bdi></strong>
            <span>{t("Tenant ID", "معرّف المستأجر")} <bdi dir="ltr">{admin.tenant}</bdi></span>
          </div>}
          <div className="setup-tools">
            <a className="setup-text" lang={ar ? "en" : "ar"} href={`/setup?lang=${ar ? "en" : "ar"}`}>{ar ? "English" : "العربية"}</a>
            {admin && <SetupAction admin={admin} lang={lang} action="logout">
              <button type="submit" className="setup-text">{t("Sign out", "تسجيل الخروج")}</button>
            </SetupAction>}
          </div>
        </div>
        <div className={admin ? "setup-content" : "setup-content setup-welcome"}>
          {!admin && <div className="setup-eyebrow">{t("Enterprise setup", "إعداد المؤسسة")}</div>}
          {error && <p role="alert">{error}</p>}
          {admin ? <AdminSetup admin={admin} lang={lang} editing={!!error} /> : (
            <>
              <h1>{t("Set up Diraya for your organisation", "إعداد دراية لمؤسستك")}</h1>
              {view ? (
                <>
                  <p>{t(
                    "Sign in as a Microsoft Global Administrator. Use your company’s AI account or choose the limited free tier where available.",
                    "سجّل الدخول بصفتك المسؤول العام في Microsoft. استخدم حساب مؤسستك للذكاء الاصطناعي أو اختر الفئة المجانية محدودة الاستخدام عند توفرها.",
                  )}</p>
                  <PermissionNotice lang={lang} />
                  <a className="setup-primary" href={`/setup/microsoft?lang=${lang}`}>
                    <span className="setup-microsoft" aria-hidden="true" />
                    {t("Sign in with Microsoft", "الدخول عبر Microsoft")}
                  </a>
                </>
              ) : (
                <p role="status">{t("Microsoft sign-in isn’t available on this site yet. You can start setup here once it’s enabled.", "تسجيل الدخول باستخدام Microsoft غير متاح على هذا الموقع حاليًا. يمكنك بدء الإعداد هنا بعد تفعيله.")}</p>
              )}
            </>
          )}
        </div>
      </section>
    </main>
  );
}
