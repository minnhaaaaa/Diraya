import { useEffect, useRef, useState } from "react";
import type { WorkFeatures, WorkOptions } from "../api/setup";

type Action = NonNullable<WorkOptions["actions"]>[number];
const emptyDocument = { folder: "", name: "", title: "" };
const draft = { action: "outlook_draft", to: [] } satisfies Action["mail"];
const command = { pattern: "[a-zA-Z0-9_\\-]{1,40}", maxLength: 40, required: true, dir: "ltr" };
const address = { type: "email", dir: "ltr", autoCapitalize: "none", spellCheck: false };

// Each editor is fully controlled. Removing an item removes its fields from the submitted value.
function entries<T>(list: T[], update: (rows: T[] | undefined) => void,
  render: (row: T, change: (patch: Partial<T>) => void, remove: () => void, number: number) => React.ReactNode) {
  return list.map((row, index) => render(row,
    patch => update(list.map((item, i) => index === i ? { ...item, ...patch } : item)),
    () => update(list.length > 1 ? list.filter((_, i) => i !== index) : undefined), index + 1));
}

function Addresses({ label, value, onChange, required = true }: {
  label: string; value?: string[]; onChange: (value: string[]) => void; required?: boolean;
}) {
  return <label>{label}
    <input {...address} multiple required={required} value={value?.join(",") ?? ""}
      onChange={e => onChange(e.target.value ? e.target.value.split(",") : [])} />
  </label>;
}

export function WorkFields({ saved, features, arabic }: {
  saved: WorkOptions; features: WorkFeatures; arabic: boolean;
}) {
  const t = (en: string, ar: string) => arabic ? ar : en;
  const keyHint = t("Use 1–40 letters A–Z, digits, hyphens or underscores.", "استخدم من 1 إلى 40 حرفًا لاتينيًا أو رقمًا أو شرطة أو شرطة سفلية.");
  const [work, setWork] = useState<WorkOptions>(saved);
  const { autoGroups, groups = [], actions = [], background, outlook, shareMail, gmail } = work;
  const update = (patch: Partial<WorkOptions>) => {
    const next = { ...work, ...patch };
    if (!next.autoGroups) delete next.directInvitations;
    next.pairMail = next.pairMail?.filter(source => next.autoGroups && next[source]);
    if (!next.pairMail?.length) delete next.pairMail;
    setWork(next);
  };
  const usesMail = actions.some(action => action.mail);
  const payload = useRef<HTMLInputElement>(null);
  const [tooLarge, setTooLarge] = useState(false);

  // Check the entire URL-encoded request against the setup endpoint's 16 KiB limit.
  // Keep unsaved entries on screen if the form would be rejected.
  useEffect(() => {
    const form = payload.current?.form;
    if (!form) return;
    function checkSize(event: SubmitEvent) {
      const data = new URLSearchParams();
      new FormData(form!).forEach((value, key) => data.append(key, String(value)));
      const exceeds = data.toString().length > 16_384;
      setTooLarge(exceeds);
      if (exceeds) event.preventDefault();
    }
    form.addEventListener("submit", checkSize);
    return () => form.removeEventListener("submit", checkSize);
  }, []);

  const removeButton = (label: string, remove: () => void) =>
    <button type="button" className="setup-text work-remove" onClick={remove}>{label}</button>;
  function resourceFields(chat: { label: string; id: string }, change: (patch: Partial<typeof chat>) => void,
    link = t("Teams chat link or ID", "رابط محادثة Teams أو معرّفها"), locked = false) {
    return <>
      <label>{t("Display name", "الاسم المعروض")}
        <input required readOnly={locked} dir="auto" value={chat.label} onChange={e => change({ label: e.target.value })} />
      </label>
      <label>{link}
        <input required readOnly={locked} dir="ltr" spellCheck={false} value={chat.id} onChange={e => change({ id: e.target.value })} />
      </label>
    </>;
  }
  function searchable(key: "chats" | "channels" | "slack" | "github", name: string, add: string, remove: string, link?: string) {
    const list = work[key] ?? [];
    if (!features[key] && !list.length) return null;
    return <>
      {entries(list, rows => update({ [key]: rows }), (item, change, drop, n) =>
        <fieldset key={n} className="work-entry">
          <legend>{name} {n}</legend>
          {resourceFields(item, change, link, !features[key])}
          {removeButton(remove, drop)}
        </fieldset>)}
      {features[key] && <button type="button" className="setup-text"
        onClick={() => update({ [key]: [...list, { id: "", label: "" }] })}>{add}</button>}
    </>;
  }
  const addAction = (mail: boolean) => update({ actions: [...actions, {
    key: "", actors: [], minutes: 0, ...(mail ? { mail: draft } : { documents: [emptyDocument] }),
  }] });

  return <>
    <input type="hidden" ref={payload} name="work" value={JSON.stringify(work)} />
    <div className="setup-work">
      <h2>{t("Work settings", "إعدادات العمل")}</h2>
      <p>{t("Use up to 25 Microsoft work sign-ins for active members. Separate addresses with commas. Microsoft permissions still apply.",
        "أدخل عناوين تسجيل الدخول إلى حسابات العمل في Microsoft لما يصل إلى 25 موظفًا من الأعضاء النشطين. افصل العناوين بفواصل إنجليزية. تبقى أذونات Microsoft سارية.")}</p>
      <fieldset>
        <legend>{t("Shared assignments", "المهام المشتركة")}</legend>
        <label className="setup-choice">
          <input type="checkbox" checked={!!autoGroups} aria-describedby="group-access"
            onChange={e => update({ autoGroups: e.target.checked || undefined })} />
          {t("Allow collaboration in all eligible Teams group chats", "السماح بالتعاون في كل محادثات Teams الجماعية المؤهلة")}
        </label>
        {autoGroups && (features.invitations || work.directInvitations) && <label className="setup-choice">
          <input type="checkbox" checked={!!work.directInvitations}
            onChange={e => update({ directInvitations: e.target.checked || undefined })} />
          {t("Let employees create a Teams chat with one colleague and Diraya. Requires Microsoft chat creation access.",
            "السماح للموظف بإنشاء محادثة Teams مع زميل واحد ودراية. يتطلب إذن إنشاء محادثات من Microsoft.")}
        </label>}
        <p>{autoGroups
          ? t("Once Diraya is in the group, employees can mention it there and share an assignment from their private chat. Everyone in the group must have access to Diraya.",
            "بعد إضافة دراية إلى المجموعة، يمكن للموظفين الإشارة إليه فيها ومشاركة مهمة من محادثتهم الخاصة. يجب أن يكون لكل عضو في المجموعة صلاحية استخدام دراية.")
          : t("Only groups listed below can receive shared assignments.", "تقتصر مشاركة المهام على المجموعات المدرجة أدناه.")}</p>
        <p id="group-access">{t("Microsoft consent for delegated Chat.ReadBasic lets Diraya check group membership. Message search is separate.",
          "للتحقق من عضوية المجموعة، يحتاج دراية إلى موافقة Microsoft على الإذن المفوّض Chat.ReadBasic. للبحث في الرسائل إعداد منفصل.")}</p>
        {entries(groups, rows => update({ groups: rows, shareMail: rows ? shareMail : undefined }), (group, change, remove, n) =>
          <fieldset key={n} className="work-entry">
            <legend>{t(`Group ${n}`, `المجموعة ${n}`)}</legend>
            {resourceFields(group, change)}
            <div className="work-pair">
              <label>{t("Group key for /share", "مفتاح المجموعة لأمر ‎/share")}
                <input {...command} title={keyHint} value={group.key} onChange={e => change({ key: e.target.value })} />
              </label>
              <label>{t("Backup sign-in (optional)", "حساب الموظف البديل (اختياري)")}
                <input {...address} value={group.backup ?? ""} onChange={e => change({ backup: e.target.value || undefined })} />
              </label>
            </div>
            {removeButton(t("Remove group", "إزالة المجموعة"), remove)}
          </fieldset>)}
        <button type="button" className="setup-text"
          onClick={() => update({ groups: [...groups, { id: "", label: "", key: "" }] })}>
          {autoGroups ? t("Add a group shortcut (optional)", "إضافة اختصار لمجموعة (اختياري)") : t("Add Teams group", "إضافة مجموعة Teams")}
        </button>
      </fieldset>
      {(features.outlook || features.chats || features.teamsMeetings || features.gmail || features.channels || features.slack || features.github ||
        outlook || gmail || work.personalChats || work.teamsMeetings || !!work.chats?.length || !!work.channels?.length || !!work.slack?.length || !!work.github?.length) && <fieldset>
        <legend>{t("Private search", "البحث الخاص")}</legend>
        <p>{t("After saving, enable your choices in Manage sources. Employees connect their own accounts in private and can only search information they can access.",
          "بعد الحفظ، فعّل اختياراتك في إدارة المصادر. يربط كل موظف حسابه في محادثة خاصة ولا يمكنه البحث إلا في المعلومات التي يحق له الاطلاع عليها.")}</p>
        {(features.outlook || outlook) && <label className="setup-choice">
          <input type="checkbox" checked={!!outlook} disabled={usesMail}
            onChange={e => update({ outlook: e.target.checked || undefined, shareMail: undefined })} />
          {t("Allow employees to search their own Outlook mailbox", "السماح لكل موظف بالبحث في بريده الخاص في Outlook")}
        </label>}
        {usesMail && <p>{t("Remove email actions before turning off Outlook.", "أزل إجراءات البريد الإلكتروني قبل تعطيل Outlook.")}</p>}
        {outlook && groups.length > 0 && <label className="setup-choice">
          <input type="checkbox" checked={!!shareMail} onChange={e => update({ shareMail: e.target.checked || undefined })} />
          {t("Let employees share a mail excerpt with listed groups after private confirmation", "السماح بمشاركة مقتطف من البريد مع المجموعات المدرجة بعد تأكيد الموظف في محادثة خاصة")}
        </label>}
        {((gmail && !features.gmail) || (!!work.slack?.length && !features.slack) || (!!work.github?.length && !features.github)) && <p>{t(
          "A saved connection is unavailable. You can keep its settings or remove it.",
          "أحد الاتصالات المحفوظة غير متاح. يمكنك الاحتفاظ بإعداداته أو إزالته.")}</p>}
        {(features.gmail || gmail) && <label className="setup-choice">
          <input type="checkbox" checked={!!gmail}
            onChange={e => update({ gmail: e.target.checked || undefined, gmailDomain: undefined })} />
          {t("Allow employees to search their own Gmail mailbox", "السماح لكل موظف بالبحث في بريده الخاص في Gmail")}
        </label>}
        {autoGroups && (["outlook", "gmail"] as const).map(source => work[source] &&
          <label className="setup-choice" key={source}>
            <input type="checkbox" checked={!!work.pairMail?.includes(source)}
              onChange={e => update({ pairMail: e.target.checked ? [...(work.pairMail ?? []), source] :
                work.pairMail?.filter(s => s !== source) })} />
            {t("Let employees approve excerpts from their own ", "السماح للموظف بالموافقة على مشاركة مقتطفات من بريده في ")}
            {source === "outlook" ? "Outlook" : "Gmail"}
            {t(" for shared answers in two-person groups.", " للإجابات المشتركة في مجموعات من شخصين.")}
          </label>)}
        {gmail && <label>{t("Google Workspace domain", "نطاق Google Workspace")}
          <input required dir="ltr" autoCapitalize="none" spellCheck={false} placeholder="company.example"
            readOnly={!features.gmail} maxLength={253} value={work.gmailDomain ?? ""} onChange={e => update({ gmailDomain: e.target.value })} />
        </label>}
        {(features.chats || work.personalChats) && <label className="setup-choice">
          <input type="checkbox" checked={!!work.personalChats} disabled={!!work.chats?.length}
            onChange={e => update({ personalChats: e.target.checked || undefined })} />
          {t("Allow employees to search their own Teams chats", "السماح لكل موظف بالبحث في محادثاته في Teams")}
        </label>}
        {(features.teamsMeetings || work.teamsMeetings) && <label className="setup-choice">
          <input type="checkbox" checked={!!work.teamsMeetings}
            onChange={e => update({ teamsMeetings: e.target.checked || undefined })} />
          {t("Allow employees to search their Teams meetings and available attendance reports",
            "السماح لكل موظف بالبحث في اجتماعاته في Teams وتقارير الحضور المتاحة له")}
        </label>}
        {work.teamsMeetings && <p>{t(
          "Employees connect their calendar and meeting details privately. Meeting chat search requires both Teams meetings and each employee’s own Teams chats. Each employee must opt in to both.",
          "يربط كل موظف تقويمه وتفاصيل اجتماعاته بشكل خاص. يتطلب البحث في محادثات الاجتماعات تفعيل اجتماعات Teams ومحادثات الموظف الخاصة في Teams وموافقة الموظف على كليهما.")}</p>}
        {!!work.chats?.length && <p>{t("Search is limited to the chats below. Remove them to allow all of each employee’s chats.",
          "يقتصر البحث على المحادثات أدناه. أزلها للسماح بالبحث في كل محادثات الموظف.")}</p>}
        {!work.personalChats && searchable("chats", t("Searchable chat", "محادثة قابلة للبحث"),
          t("Add chat for search", "إضافة محادثة للبحث"), t("Remove chat", "إزالة المحادثة"))}
        {searchable("channels", t("Teams channel", "قناة Teams"),
          t("Add Teams channel", "إضافة قناة Teams"), t("Remove Teams channel", "إزالة قناة Teams"),
          t("Teams channel link or team ID:channel ID", "رابط قناة Teams أو معرّف الفريق:معرّف القناة"))}
        {searchable("slack", t("Public Slack channel", "قناة Slack عامة"),
          t("Add public Slack channel", "إضافة قناة Slack عامة"), t("Remove Slack channel", "إزالة قناة Slack"),
          t("Slack browser URL or workspace ID:channel ID", "رابط Slack من المتصفح أو معرّف مساحة العمل:معرّف القناة"))}
        {!!work.slack?.length && <p>{t("Use public channels from one Slack workspace. Copy the address from app.slack.com/client.",
          "استخدم قنوات عامة من مساحة عمل واحدة في Slack. انسخ العنوان من app.slack.com/client.")}</p>}
        {searchable("github", t("GitHub repository", "مستودع GitHub"),
          t("Add GitHub repository", "إضافة مستودع GitHub"), t("Remove GitHub repository", "إزالة مستودع GitHub"),
          t("GitHub repository link or owner/name", "رابط مستودع GitHub أو المالك/الاسم"))}
        {!!work.github?.length && <p>{t("Add up to five repositories. Diraya can read code, commits, issues and pull requests. It can’t change anything in GitHub.",
          "أضف حتى خمسة مستودعات. يمكن لدراية قراءة الشيفرة والتعديلات والمشكلات وطلبات السحب، ولا يمكنها تغيير أي شيء في GitHub.")}</p>}
      </fieldset>}
      {(features.actions || !!actions.length) && <fieldset>
        <legend>{t("Approved actions", "إجراءات تتطلب موافقة")}</legend>
        <p>{t("Each action needs private approval before it runs. Enable Outlook above for email actions. Word files go to a folder in the selected SharePoint library.",
          "يجب تأكيد كل إجراء في محادثة خاصة قبل تنفيذه. فعّل Outlook أعلاه لإجراءات البريد. تُحفظ ملفات Word في مجلد بمكتبة SharePoint المحددة.")}</p>
        {entries(actions, rows => update({ actions: rows }), (action, change, remove, n) => {
          const { documents = [], mail } = action;
          return <fieldset key={n} className="work-entry">
            <legend>{t(`Action ${n}`, `الإجراء ${n}`)}</legend>
            <div className="work-pair">
              <label>{t("Action key for /do", "مفتاح الإجراء لأمر ‎/do")}
                <input {...command} title={keyHint} value={action.key} onChange={e => change({ key: e.target.value })} />
              </label>
              <label>{t("Approval window (minutes)", "مهلة الموافقة (بالدقائق)")}
                <input type="number" required min={1} max={1440} value={action.minutes || ""}
                  onChange={e => change({ minutes: Number(e.target.value) })} />
              </label>
            </div>
            <Addresses label={t("Allowed employee sign-ins", "حسابات الموظفين المصرح لهم")}
              value={action.actors} onChange={actors => change({ actors })} />
            {entries(documents, rows => change({ documents: rows }), (doc, edit, removeDocument, i) =>
              <fieldset key={i} className="work-entry">
                <legend>{t(`Word document ${i}`, `مستند Word رقم ${i}`)}</legend>
                <label>{t("SharePoint folder item ID", "معرّف عنصر المجلد في SharePoint")}
                  <input dir="ltr" required value={doc.folder} onChange={e => edit({ folder: e.target.value })} />
                </label>
                <div className="work-pair">
                  <label>{t("File name (.docx)", "اسم الملف (‎.docx)")}
                    <input dir="auto" maxLength={200} pattern=".+\.docx" required value={doc.name}
                      onChange={e => edit({ name: e.target.value })} />
                  </label>
                  <label>{t("Document title", "عنوان المستند")}
                    <input dir="auto" required maxLength={256} value={doc.title} onChange={e => edit({ title: e.target.value })} />
                  </label>
                </div>
                {(mail || documents.length > 1) && removeButton(t("Remove document", "إزالة المستند"), removeDocument)}
              </fieldset>)}
            {mail && <>
              <fieldset>
                <legend>{t("Email action", "إجراء البريد الإلكتروني")}</legend>
                <div className="setup-options">
                  {(["outlook_draft", "outlook_send"] as const).map(action =>
                    <button key={action} type="button" aria-pressed={mail.action === action}
                      onClick={() => change({ mail: { ...mail, action } })}>
                      {action === "outlook_draft" ? t("Save a draft", "حفظ مسودة") : t("Send email after approval", "إرسال البريد بعد الموافقة")}
                    </button>)}
                </div>
              </fieldset>
              <Addresses label={t("To", "إلى")} value={mail.to} onChange={to => change({ mail: { ...mail, to } })} />
              <div className="work-pair">
                <Addresses label={t("Cc (optional)", "نسخة (اختياري)")} required={false} value={mail.cc}
                  onChange={cc => change({ mail: { ...mail, cc: cc.length ? cc : undefined } })} />
                <Addresses label={t("Bcc (optional)", "نسخة مخفية (اختياري)")} required={false} value={mail.bcc}
                  onChange={bcc => change({ mail: { ...mail, bcc: bcc.length ? bcc : undefined } })} />
              </div>
              {documents.length > 0 && removeButton(t("Remove email", "إزالة البريد"), () => change({ mail: undefined }))}
            </>}
            {features.actions && <div className="work-add">
              <button type="button" className="setup-text" onClick={() => change({ documents: [...documents, emptyDocument] })}>
                {t("Add Word document", "إضافة مستند Word")}
              </button>
              {outlook && !mail && <button type="button" className="setup-text" onClick={() => change({ mail: draft })}>
                {t("Include email", "إضافة خطوة بريد إلكتروني")}
              </button>}
            </div>}
            {removeButton(t("Remove action", "إزالة الإجراء"), remove)}
          </fieldset>;
        })}
        {features.actions && <div className="work-add">
          <button type="button" className="setup-text" onClick={() => addAction(false)}>{t("Add Word action", "إضافة إجراء Word")}</button>
          {outlook && <button type="button" className="setup-text" onClick={() => addAction(true)}>{t("Add email action", "إضافة إجراء بريد إلكتروني")}</button>}
        </div>}
      </fieldset>}
      {(features.background || background) && <fieldset>
        <legend>{t("Background work", "العمل في الخلفية")}</legend>
        <label className="setup-choice">
          <input type="checkbox" checked={!!background}
            onChange={e => update({ background: e.target.checked ? { actors: [], until: "" } : undefined })} />
          {t("Allow employees to watch assignments for changes", "السماح للموظفين بمتابعة التغييرات في المهام")}
        </label>
        {background && <>
          <p>{t("Each participant must separately grant Microsoft access for background work. Only research can run while they’re away.",
            "يجب على كل مشارك منح إذن Microsoft منفصل للعمل في الخلفية. يقتصر العمل أثناء غيابه على البحث.")}</p>
          <Addresses label={t("Participant sign-ins", "حسابات المشاركين")} value={background.actors}
            onChange={actors => update({ background: { ...background, actors } })} />
          <label>{t("Access expires (UTC)", "انتهاء الصلاحية بالتوقيت العالمي (UTC)")}
            <input type="datetime-local" dir="ltr" required step="1" max="9999-12-31T23:59:59" value={background.until.slice(0, 19)}
              onChange={e => {
                const date = new Date(e.target.value + "Z");
                update({ background: { ...background, until: Number.isFinite(date.valueOf()) ? date.toISOString() : "" } });
              }} />
          </label>
        </>}
      </fieldset>}
    </div>
    {saved.background && <p>{t(
      "Saving organisation settings clears existing background permissions. Participants must reconnect in Teams to resume monitoring.",
      "يؤدي حفظ إعدادات المؤسسة إلى إزالة أذونات العمل في الخلفية الحالية. لاستئناف المتابعة، على المشاركين إعادة الاتصال عبر Teams.",
    )}</p>}
    {tooLarge && <p role="alert">{t("These settings are too large. Shorten links or remove some entries before saving.",
      "حجم الإعدادات كبير جدًا. اختصر الروابط أو أزل بعض العناصر قبل الحفظ.")}</p>}
  </>;
}
