import { Panels } from "./Panels";
import { Playground } from "./Playground";
import { Overview } from "./Overview";
import { ArrowsClockwise, Buildings, Globe, SignOut, SlidersHorizontal } from "@phosphor-icons/react/dist/ssr";
import { AdminRail } from "../admin/AdminRail";
import { ThemeToggle } from "../theme";
import { PageHero } from "../admin/PageHero";
import type { SetupView } from "../api/setup";
import { SaveSettingsButton, SettingsFields } from "./SettingsFields";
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
    ["work", ["Review the work settings below. Check chat links, employee sign-ins, destinations and expiry. Only previously saved settings are shown.", "راجع إعدادات العمل أدناه. تحقّق من روابط المحادثات وحسابات الموظفين والوجهات وتاريخ الانتهاء. تظهر الإعدادات المحفوظة سابقًا فقط."]],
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
        ? t("Save your settings to request installation for all active members.",
          "احفظ الإعدادات لطلب التثبيت لكل الأعضاء النشطين.")
        : t("Have a Teams administrator approve and install the app for all active members. Test access with an employee account.",
          "اطلب من مسؤول Teams الموافقة على التطبيق وتثبيته لكل الأعضاء النشطين. اختبر الوصول باستخدام حساب موظف.")}</p>
    </>
  );
  const running = status.state === "running" || status.state === "pending";
  return (
    <>
      <h2>{t("Teams installation", "التثبيت في Teams")}</h2>
      {running && <RefreshProgress />}
      <div aria-live="polite">
        <p>{status.state === "pending" ? t("Installation requested", "تم طلب التثبيت")
          : status.state === "running" ? t("Installing and checking each account in Teams", "جارٍ التثبيت والتحقق من كل حساب في Teams")
          : status.state === "attention" ? t("Check app approval and permissions in Teams before retrying.", "تحقّق من اعتماد التطبيق والأذونات في Teams قبل إعادة المحاولة.")
          : t("Checks finished. Test access with an employee account.", "اكتمل التحقّق. اختبر الوصول باستخدام حساب موظف.")}</p>
        <div className="setup-meter" aria-hidden="true">
          {[status.verified, status.pending, status.skipped, status.failed].map((n,i) =>
            <span key={i} style={{flexGrow:n}} />)}
        </div>
        <dl className="setup-health setup-install">
          <div><dt>{t("Verified", "تم التحقق")}</dt><dd>{status.verified} {t("of", "من")} {status.total}</dd></div>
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
  const { provider, model, site, audience, retentionDays, sites, defaults, defaultDays } = admin;
  const { embeddingProvider, canInstall, installRequested, freeAvailable, work, workFeatures } = admin;
  const ready = phase === "active" && appReady && workerReady;
  // Editing work settings must not widen the enrolled audience or opt a manual rollout into installation.
  const selected = audience === "selected";
  const install = canInstall && (!provider || installRequested);
  const settings = (
    <SetupAction admin={admin} lang={lang} action="save">
      <SettingsFields key={admin.tenant + "." + admin.version} saved={{ provider, embeddingProvider, model, site, retentionDays,
        sites, defaults, defaultDays, freeAvailable, work, workFeatures }}
        arabic={lang === "ar"} />
      {!provider && <p>{t("Saving locks your provider choices and SharePoint site.", "بعد الحفظ لن تتمكن من تغيير المزوّدين وموقع SharePoint هنا.")}</p>}
      <input type="hidden" name="audience" value={audience ?? "all"} />
      {selected && <input type="hidden" name="employees" value={admin.employees?.split(/\r?\n/).join(",") ?? ""} />}
      {install && <input type="hidden" name="install" value="yes" />}
      {selected && <p>{t("Access stays limited to the selected employees.", "يبقى الوصول مقتصرًا على الموظفين المحددين.")}</p>}
      {!provider && !selected && (
        <p>{install
          ? t("Saving requests Teams installation for all active members. Guests are excluded.", "يطلب الحفظ تثبيت دراية في Teams لجميع الأعضاء النشطين باستثناء الضيوف.")
          : t("Saving enables Diraya for all active members except guests.", "يفعّل الحفظ دراية لكل الأعضاء النشطين باستثناء الضيوف.")}</p>
      )}
      <SaveSettingsButton arabic={lang === "ar"}>
        {phase === "failed" ? t("Save and retry", "حفظ وإعادة المحاولة") :
          ready ? t("Save changes", "حفظ التغييرات") : t("Save and start setup", "حفظ وبدء الإعداد")}
      </SaveSettingsButton>
    </SetupAction>
  );
  const reconnect = (
    <SetupAction admin={admin} lang={lang} action="consent">
      <button type="submit" className={consent ? "setup-text" : "setup-primary"}>
        {consent && <ArrowsClockwise aria-hidden />}
        {consent ? t("Reconnect Microsoft 365", "إعادة ربط Microsoft 365") : t("Review permissions in Microsoft", "مراجعة الأذونات في Microsoft")}
      </button>
    </SetupAction>
  );
  if (!consent) return (
    <>
      <PageHero title={t("Connect Microsoft 365", "ربط Microsoft 365")}>
        <PermissionNotice lang={lang} />
        {reconnect}
      </PageHero>
    </>
  );
  const watchInstructions = work?.background && <>
        <h2>{t("Connect background work", "ربط العمل في الخلفية")}</h2>
        <p>{t("Each participant sends ", "يرسل كل مشارك ")}<bdi dir="ltr">/connect-watch</bdi>
          {t(" in their private Teams chat with Diraya. After Microsoft sign-in, choose Watch changes on the assignment. To withdraw access, send ",
            " في محادثته الخاصة مع دراية في Teams. بعد تسجيل الدخول بحساب Microsoft، اختر متابعة التغييرات في المهمة. لإلغاء الإذن، أرسل ")}
          <bdi dir="ltr">/disconnect-watch</bdi>.</p>
      </>;
  if (ready && editing) return (
    <>
      <a className="setup-text" href={`/setup?lang=${lang}`}>{t("Back to rollout", "العودة إلى النشر")}</a>
      <PageHero title={t("Organisation settings", "إعدادات المؤسسة")}>
        <p>{t("Choose the AI, the files and the work Diraya can help with.", "اختر الذكاء الاصطناعي والملفات والأعمال التي تساعد فيها دراية.")}</p>
      </PageHero>
      {settings}
      {watchInstructions}
    </>
  );
  if (ready) return (
    <>
      <Overview admin={admin} ar={lang === "ar"} />
      <h2>{t("Organisation rollout", "النشر في المؤسسة")}</h2>
      <div className="setup-panel">
        <TeamsInstallation admin={admin} lang={lang} />
      </div>
      {(work?.outlook || work?.gmail || work?.personalChats || work?.teamsMeetings || !!work?.chats?.length || !!work?.channels?.length || !!work?.slack?.length || !!work?.github?.length) && <p>{t(
        "Choose which approved private sources to enable in Manage sources.",
        "اختر المصادر الخاصة المعتمدة التي تريد تفعيلها في إدارة المصادر.",
      )}</p>}
      {watchInstructions}
      <div className="setup-maintenance">
        <a className="setup-row" href={`/setup?lang=${lang}&panel=settings`}>
          <SlidersHorizontal aria-hidden />{t("Organisation settings", "إعدادات المؤسسة")}
        </a>
        {reconnect}
      </div>
    </>
  );
  if (phase === "queued" || phase === "provisioning" || phase === "active") return (
    <>
      <PageHero title={t("Setting up Diraya", "جارٍ إعداد دراية")}>
        <p aria-live="polite">{phase === "active"
          ? t("Storage is ready. Checking both services.", "أصبحت مساحة التخزين جاهزة. جارٍ التحقق من الخدمتين.")
          : phase === "provisioning"
            ? t("Preparing private storage for your organisation.", "جارٍ تجهيز مساحة تخزين خاصة بمؤسستك.")
            : t("Settings saved. This page updates as each service comes online.", "حُفظت الإعدادات. تُحدَّث الصفحة تلقائيًا عند بدء تشغيل كل خدمة.")}</p>
      </PageHero>
      <RefreshProgress key={phase} />
      {reason === "delayed" && <p role="status">{t(
        "Setup is taking longer than expected. We’ll keep checking automatically.",
        "يستغرق الإعداد وقتًا أطول من المعتاد. سنواصل التحقق تلقائيًا.",
      )}</p>}
      <dl className="setup-health" aria-live="polite" aria-atomic="true">
        <div><dt>{t("Application", "التطبيق")}</dt><dd>{appReady ? t("Ready", "جاهز") : t("Checking", "جارٍ التحقق")}</dd></div>
        <div><dt>{t("Background worker", "خدمة الخلفية")}</dt><dd>{workerReady ? t("Ready", "جاهزة") : t("Checking", "جارٍ التحقق")}</dd></div>
      </dl>
      <a className="setup-primary" href={`/setup?lang=${lang}`}>{t("Refresh status", "تحديث الحالة")}</a>
    </>
  );
  return (
    <>
      <PageHero title={t("Organisation settings", "إعدادات المؤسسة")}>
        <p>{t("Choose the AI, the files and the work Diraya can help with.", "اختر الذكاء الاصطناعي والملفات والأعمال التي تساعد فيها دراية.")}</p>
      </PageHero>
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

export function SetupScreen({ view, lang, result, google, email, panel }: { panel?: string; google: boolean; email?: string; view?: SetupView; lang: Language; result: string }) {
  const ar = lang === "ar";
  const t = (en: string, arabic: string) => ar ? arabic : en;
  const admin = view?.state === "admin" ? view : undefined;
  const error = view && errorMessage(result, ar);
  const editing = panel === "settings" || !!error;
  const active = editing ? "settings" : ["playground","team","billing","usage","legal","account","security","advanced"].includes(panel ?? "") ? panel : undefined;
  const language = <a className="setup-text" lang={ar ? "en" : "ar"} href={`/setup?lang=${ar ? "en" : "ar"}${active ? "&panel=" + active : ""}`}><Globe aria-hidden />{ar ? "English" : "العربية"}</a>;
  if (!admin && active === "playground") return (
    <main className="diraya-setup" lang={lang} dir={ar ? "rtl" : "ltr"}>
      <AdminRail ar={ar} panel={active} guest />
      <section>
        <div className="setup-top"><div className="setup-tools">{language}<ThemeToggle ar={ar} /></div></div>
        <div className="setup-content"><Playground ar={ar}/></div>
      </section>
    </main>
  );
  if (!admin) {
    const microsoft = <>
      <span className="setup-microsoft" aria-hidden="true"><i/><i/><i/><i/></span>
      {t("Sign in with Microsoft", "الدخول عبر Microsoft")}
    </>;
    const googleLabel = <>
      <img src="/logos/google.png" alt="" width="20" height="20" />
      {t("Sign in with Google", "الدخول عبر Google")}
    </>;
    return <main className="diraya-setup setup-login" lang={lang} dir={ar ? "rtl" : "ltr"}>
      <div className="login-art">
        <img className="hero-mark" src="/diraya.svg" alt="" />
        <p>{t("Ask once. See where the answer came from.", "اسأل مرة واحدة، واعرف مصدر الإجابة.")}</p>
      </div>
      <div className="login-side">
      <div className="setup-tools">{language}<ThemeToggle ar={ar} /></div>
      <div className="login-box">
        <a href="/" className="admin-logo" dir="ltr"><img src="/diraya.svg" alt="" width="40" height="40" />Diraya</a>
        <h1>{email ? t("Your account", "حسابك") : t("Sign in to Diraya", "تسجيل الدخول إلى دراية")}</h1>
        {result === "google" ? <p role="alert">{t("Google sign-in didn’t finish. Try again.", "لم يكتمل تسجيل الدخول عبر Google. حاول مجددًا.")}</p>
          : error && <p role="alert">{error}</p>}
        {email ? <>
          <p><bdi>{email}</bdi></p>
          <a className="login-provider" href="/#videos">{t("Video guides", "أدلة الفيديو")}</a>
          <p>{t("Your Google account is signed in. To set up Microsoft 365, sign out and use a Microsoft Global Administrator account.", "تم تسجيل الدخول عبر Google. لإعداد Microsoft 365، سجّل الخروج ثم استخدم حساب مسؤول عام في Microsoft.")}</p>
          <form action={`/setup/google?lang=${lang}`} method="post"><button className="setup-text">{t("Sign out", "تسجيل الخروج")}</button></form>
        </> : <p>{t("Choose your work account.", "اختر حساب العمل.")}</p>}
        {!email && (view ? <a className="login-provider" href={`/setup/microsoft?lang=${lang}`}>{microsoft}</a>
          : <p role="status">{t("Microsoft sign-in isn’t available here yet.", "تسجيل الدخول عبر Microsoft غير متاح حاليًا.")}</p>)}
        {!email && (google ? <a className="login-provider" href={`/setup/google?lang=${lang}`}>{googleLabel}</a>
          : <button className="login-provider" disabled>{googleLabel}<small>{t("Not configured", "غير مفعّل")}</small></button>)}
        <a className="setup-text" style={{marginTop:16,fontSize:14}} href={`/setup?lang=${lang}&panel=playground`}>{t("Try the Playground","جرّب دراية")}</a>
      </div>
      </div>
    </main>;
  }
  const steps = [
    t("Connect Microsoft 365", "ربط Microsoft 365"),
    t("Choose AI and SharePoint", "اختيار المزوّد وموقع SharePoint"),
    t("Roll out in Teams", "النشر في Teams"),
  ];
  const current = !admin.consent ? 0 :
    admin.phase === "active" && admin.appReady && admin.workerReady ? 2 : 1;

  return (
    <main className="diraya-setup" lang={lang} dir={ar ? "rtl" : "ltr"}>
      <AdminRail ar={ar} panel={active} sourcesUrl={current === 2 ? admin.sourcesUrl : undefined}>
        {current !== 2 ? <ol aria-label={t("Setup progress", "تقدّم الإعداد")}>
          {steps.map((step, i) => (
            <li key={step} aria-current={i === current ? "step" : undefined}>
              <span aria-hidden="true">{i < current ? "✓" : i + 1}</span>
              {step}
            </li>
          ))}
        </ol> : null}
      </AdminRail>
      <section>
        <div className="setup-top">
          <div className="setup-identity">
            <Buildings aria-hidden /><strong><bdi>{admin.organisation}</bdi></strong>

          </div>
          <div className="setup-tools">
            {language}
            <ThemeToggle ar={ar} />
            <SetupAction admin={admin} lang={lang} action="logout">
              <button type="submit" className="setup-text"><SignOut aria-hidden />{t("Sign out", "تسجيل الخروج")}</button>
            </SetupAction>
          </div>
        </div>
        <div className="setup-content">
          {error && <p role="alert">{error}</p>}
          {active && !editing && (current === 2 || active === "playground")
            ? <Panels panel={active} admin={admin} ar={ar} />
            : <AdminSetup admin={admin} lang={lang} editing={editing} />}
        </div>
      </section>
    </main>
  );
}
