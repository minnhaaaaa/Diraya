"use client";

import { useEffect, useRef, useState } from "react";
import type { SourceCommand, SourceName, SourceResult, SourceRow } from "../../../../company-brain/src/source-contract";

type List = Extract<SourceResult, { kind: "list" }>;
type Review = Extract<SourceResult, { kind: "review" }>;
type Props = {
  initial: List;
  submitAction: (command: SourceCommand) => Promise<SourceResult | null>;
  language?: "en" | "ar";
};

const services = {
  sharepoint: ["SharePoint", "PDFs in approved document libraries", "ملفات PDF في مكتبات المستندات المعتمدة"],
  outlook: [
    "Outlook",
    "Work email and approved shared mailboxes",
    "البريد المهني وصناديق البريد المشتركة المعتمدة",
  ],
  teams: ["Microsoft Teams", "Permitted conversations and channels", "المحادثات والقنوات المسموح بها"],
  gmail: [
    "Gmail",
    "Individual work email in Google Workspace",
    "البريد المهني لكل مستخدم في Google Workspace",
  ],
  slack: ["Slack", "Selected channels, threads and files", "القنوات والمحادثات والملفات المحددة"],
  entra: [
    "Microsoft Entra",
    "Directory lookups for people and responsibilities",
    "البحث عن الأشخاص ومسؤولياتهم في دليل المؤسسة",
  ],
} as const;

const states = {
  ready: ["Ready", "جاهز"],
  syncing: ["Syncing", "جارٍ التحديث"],
  attention: ["Needs review", "يحتاج إلى مراجعة"],
  pending_consent: ["Pending consent", "بانتظار الموافقة"],
  disconnected: ["Disconnected", "غير متصل"],
  restricted: ["Restricted", "وصول محدود"],
  unavailable: ["Unavailable", "غير متاح"],
} as const;

const paths = {
  stack: "M12 3 2 8l10 5 10-5-10-5ZM2 12l10 5 10-5M2 16l10 5 10-5",
  reload: "M20 10a8 8 0 1 0-1.6 7M20 4v6h-6",
  close: "m6 6 12 12M6 18 18 6",
  lock: "M6 10h12a1 1 0 0 1 1 1v9H5v-9a1 1 0 0 1 1-1Zm2 0V7a4 4 0 0 1 8 0v3m-4 4v2",
  sharepoint: "M8 6V4h12v13h-3M4 7h12v14H4ZM8 11h4m-4 4h4",
  outlook: "M10 7V4h11v15H10m1-10 5 4 5-4M2 7h10v12H2Zm7 6c0 4-4 4-4 0s4-4 4 0",
  teams:
    "M10 21H5v-2m-2-9h10v8H3Zm3 3h4m-2 0v3M7 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0m9 5h5v5a4 4 0 0 1-5 4m0-14a2 2 0 1 1 0 3",
  gmail: "M3 19V5l9 7 9-7v14M3 8l9 7 9-7",
  slack: "M9 4v6M4 9h2m14 0h-6m1-5v2m0 14v-6m5 1h-2M4 15h6m-1 5v-2",
  entra: "M12 3 2 16l10 5 10-5L12 3Zm0 0 4 12-14 1m14-1 6 1",
};
function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "slack" ? 3.5 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

export function Sources({ initial, submitAction, language = "en" }: Props) {
  const ar = language === "ar";
  const label = (en: string, arabic: string) => (ar ? arabic : en);
  const [data, setData] = useState<List | null>(initial);
  const [edit, setEdit] = useState<SourceRow | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [notice, setNotice] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const saving = useRef(false);
  const closeLabel = label("Cancel", "إلغاء");

  useEffect(() => {
    const modal = dialog.current;
    if (edit && !modal?.open) modal?.showModal();
    if (!edit && modal?.open) modal.close();
    if (review) cancel.current?.focus();
  }, [edit, review]);
  useEffect(() => {
    if (error) alert.current?.focus();
  }, [error]);

  function open(row: SourceRow) {
    setSelected(row.selected);
    setEdit(row);
    setReview(null);
    setNotice("");
    setError(false);
  }
  function close() {
    if (saving.current) return;
    setEdit(null);
    setReview(null);
    setError(false);
  }
  async function send(command: SourceCommand) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(false);
    setNotice("");
    try {
      const result = await submitAction(command);
      if (!result) {
        setData(null);
        setEdit(null);
        setReview(null);
        setError(true);
      } else if (result.kind === "authorize") {
        const target = new URL(result.path, window.location.origin);
        if (target.origin !== window.location.origin || !result.path.startsWith("/")) throw new Error();
        window.location.assign(target.href);
      } else if (result.kind === "review") {
        setReview(result);
      } else {
        setData(result);
        setReview(null);
        setEdit(null);
        setNotice(
          command.action === "list"
            ? label("Status refreshed.", "تم تحديث الحالة.")
            : label("Source settings saved.", "تم حفظ إعدادات المصادر."),
        );
      }
    } catch {
      setError(true);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  const failure = error && (
    <p className="ds-error" ref={alert} role="alert" tabIndex={-1}>
      {label(
        "Couldn’t verify the change. Refresh to check your access and the latest settings.",
        "تعذّر التحقق من التغيير. حدّث الصفحة لمراجعة صلاحياتك وآخر الإعدادات.",
      )}
    </p>
  );
  if (!data)
    return (
      <section className="diraya-sources">
        {failure}
        <button type="button" onClick={() => window.location.reload()}>
          <Icon name="reload" />
          {label("Refresh", "تحديث")}
        </button>
      </section>
    );

  function connect(source: SourceName) {
    void send({ action: "connect", source });
  }
  function badge(row: SourceRow) {
    return (
      <span className="ds-status" data-state={row.status}>
        {states[row.status][ar ? 1 : 0]}
      </span>
    );
  }
  return (
    <section className="diraya-sources" dir={ar ? "rtl" : "ltr"} lang={language} aria-labelledby="ds-title">
      <div className="ds-header">
        <div>
          <div className="ds-brand">
            <Icon name="stack" />
            {label("Diraya", "دراية")}
            <span aria-hidden="true">/</span>
            {label("Company Brain", "ذاكرة المؤسسة")}
          </div>
          <h1 id="ds-title">{label("Knowledge sources", "مصادر المعرفة")}</h1>
        </div>
        <button type="button" onClick={() => void send({ action: "list" })} disabled={busy}>
          <Icon name="reload" />
          {busy && !edit ? label("Checking…", "جارٍ التحقق…") : label("Refresh", "تحديث")}
        </button>
      </div>
      <p className="ds-lead">
        {label(
          "Choose which sources Diraya can search for your organisation.",
          "اختر المصادر التي يمكن لدراية البحث فيها للإجابة عن أسئلة فريقك.",
        )}
      </p>
      <p role="status" className="ds-notice">
        {notice}
      </p>
      {data.notifyFailed && (
        <p role="alert" className="ds-error">
          {label(
            "Settings saved. The sync worker could not be notified. Check the worker before relying on new results.",
            "تم حفظ الإعدادات، لكن تعذّر إشعار خدمة المزامنة. تحقّق منها قبل الاعتماد على النتائج الجديدة.",
          )}
        </p>
      )}
      {!edit && failure}
      <ul className="ds-panel" aria-busy={busy}>
        {data.rows.map((row) => {
          const [name, en, arabic] = services[row.source];
          const action = row.active
            ? label("Configure", "إعداد")
            : row.status === "pending_consent"
              ? label("Continue", "متابعة")
              : label("Connect", "ربط");
          return (
            <li key={row.source}>
              <span className="ds-mark" data-source={row.source}>
                <Icon name={row.source} />
              </span>
              <div className="ds-detail">
                <h2>
                  <bdi>{name}</bdi>
                </h2>
                <p>{label(en, arabic)}</p>
                {row.progress && (
                  <>
                    <p className="ds-count">
                      {label(
                        `PDFs: ${row.progress.files} · Pending: ${row.progress.pending} · For review: ${row.progress.issues}`,
                        `ملفات PDF: ${row.progress.files} · قيد المعالجة: ${row.progress.pending} · للمراجعة: ${row.progress.issues}`,
                      )}
                    </p>
                    {row.progress.scanFailed && (
                      <p className="ds-warning">
                        {label(
                          "A library scan failed. Recent changes may be missing.",
                          "تعذّر فحص إحدى المكتبات. قد لا تظهر التغييرات الأخيرة.",
                        )}
                      </p>
                    )}
                    {row.progress.oldestScanAt !== null && (
                      <p>
                        {row.selected.length === 1
                          ? label("Last complete scan", "آخر فحص مكتمل")
                          : label(
                              "Oldest complete scan across libraries",
                              "أقدم فحص مكتمل بين المكتبات",
                            )}{" "}
                        <bdi>
                          {new Date(row.progress.oldestScanAt).toLocaleString(ar ? "ar-AE" : "en-GB", {
                            dateStyle: "medium",
                            timeStyle: "short",
                            timeZone: "UTC",
                          })}{" "}
                          UTC
                        </bdi>
                      </p>
                    )}
                  </>
                )}
              </div>
              {badge(row)}
              <button
                type="button"
                aria-label={action + " " + name}
                disabled={busy || (!row.active && !row.action)}
                onClick={() => (row.action === "connect" && !row.active ? connect(row.source) : open(row))}
              >
                {action}
              </button>
            </li>
          );
        })}
      </ul>
      <p className="ds-foot">
        <Icon name="lock" />
        {label(
          "Connecting a source keeps each employee’s existing access permissions.",
          "يحتفظ كل موظف بصلاحياته الحالية عند ربط أي مصدر.",
        )}
      </p>

      <dialog
        ref={dialog}
        aria-labelledby="ds-edit"
        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
      >
        {edit && (
          <div className="ds-body">
            <div className="ds-top">
              <span className="ds-mark" data-source={edit.source}>
                <Icon name={edit.source} />
              </span>
              <h2 id="ds-edit">
                <bdi>{services[edit.source][0]}</bdi>
              </h2>
              <button
                className="ds-x"
                type="button"
                disabled={busy}
                aria-label={label("Close", "إغلاق")}
                onClick={close}
              >
                <Icon name="close" />
              </button>
            </div>
            {review ? (
              <div className="ds-review">
                <h3>
                  {review.disconnect
                    ? label("Disconnect this source?", "هل تريد فصل هذا المصدر؟")
                    : label("Reduce access?", "هل تريد تقليص النطاق؟")}
                </h3>
                {review.source === "sharepoint" ? (
                  <>
                    <p>
                      {label(
                        "Diraya will remove the affected PDFs from its index and stop work that depends on them. The original files stay in SharePoint.",
                        "ستحذف دراية الملفات المعنية من فهرسها وتوقف العمل الذي يعتمد عليها. تبقى الملفات الأصلية في SharePoint.",
                      )}
                    </p>
                    <dl>
                      {[
                        [label("Libraries", "المكتبات"), review.removed],
                        [label("PDFs", "ملفات PDF"), review.files],
                        [label("Assignments", "المهام"), review.assignments],
                      ].map(([name, n]) => (
                        <div key={name}>
                          <dt>{name}</dt>
                          <dd>{n}</dd>
                        </div>
                      ))}
                    </dl>
                  </>
                ) : (
                  <p>
                    {label(
                      `Diraya will stop using ${review.removed} selected resources. Other sources will stay connected.`,
                      `ستتوقف دراية عن استخدام الموارد المحددة وعددها ${review.removed}. ستظل المصادر الأخرى متصلة.`,
                    )}
                  </p>
                )}
              </div>
            ) : (
              <>
                {edit.action === "configure" ? (
                  <>
                    <fieldset disabled={busy}>
                      <legend>
                        {edit.source === "sharepoint"
                          ? label("Document libraries", "مكتبات المستندات")
                          : label("Approved access", "نطاق الوصول المعتمد")}
                      </legend>
                      {edit.status === "restricted" && (
                        <p className="ds-warning">
                          {label(
                            "Some selections are no longer authorised. Review what will be removed before saving.",
                            "لم تعد بعض الموارد معتمدة. راجع ما سيُزال قبل حفظ التغييرات.",
                          )}
                        </p>
                      )}
                      <p>
                        {edit.source === "sharepoint"
                          ? label(
                              "Diraya automatically indexes PDFs in the libraries you select.",
                              "تفهرس دراية ملفات PDF تلقائيًا في المكتبات التي تختارها.",
                            )
                          : label(
                              "Choose from the resources approved for this connection.",
                              "اختر الموارد المعتمدة لهذا الاتصال.",
                            )}
                      </p>
                      <div className="ds-options">
                        {edit.options.map((option) => (
                          <label key={option.id}>
                            <input
                              type="checkbox"
                              checked={selected.includes(option.id)}
                              onChange={(event) =>
                                setSelected(
                                  event.target.checked
                                    ? [...selected, option.id]
                                    : selected.filter((id) => id !== option.id),
                                )
                              }
                            />
                            <bdi>{option.label}</bdi>
                          </label>
                        ))}
                      </div>
                      {!selected.length && (
                        <p>
                          {edit.active
                            ? label(
                                "Select a resource or disconnect this source.",
                                "اختر موردًا أو افصل هذا المصدر.",
                              )
                            : label("Select at least one resource.", "اختر موردًا واحدًا على الأقل.")}
                        </p>
                      )}
                    </fieldset>
                  </>
                ) : (
                  <p>
                    {label(
                      "Access could not be verified. You can still disconnect this source.",
                      "تعذّر التحقق من صلاحية الوصول. لا يزال بإمكانك فصل هذا المصدر.",
                    )}
                  </p>
                )}
              </>
            )}
            {failure}
            <div className="ds-actions" aria-busy={busy}>
              {!review && edit.active && (
                <button
                  type="button"
                  className="ds-remove"
                  disabled={busy}
                  onClick={() =>
                    void send({ action: "disconnect", source: edit.source, revision: edit.revision })
                  }
                >
                  {label("Disconnect", "فصل")}
                </button>
              )}
              <button type="button" ref={cancel} disabled={busy} onClick={close}>
                {closeLabel}
              </button>
              {review ? (
                <button
                  type="button"
                  className="ds-danger"
                  disabled={busy}
                  onClick={() => void send({ action: "confirm", source: review.source, token: review.token })}
                >
                  {busy
                    ? label("Applying…", "جارٍ التطبيق…")
                    : review.disconnect
                      ? label("Confirm disconnect", "تأكيد الفصل")
                      : label("Confirm changes", "تأكيد التغييرات")}
                </button>
              ) : edit.action === "configure" ? (
                <button
                  type="button"
                  className="ds-primary"
                  disabled={busy || !selected.length}
                  onClick={() =>
                    void send({
                      action: "save",
                      source: edit.source,
                      revision: edit.revision,
                      resources: selected,
                    })
                  }
                >
                  {busy ? label("Checking…", "جارٍ التحقق…") : label("Save changes", "حفظ التغييرات")}
                </button>
              ) : edit.action === "connect" ? (
                <button
                  type="button"
                  className="ds-primary"
                  disabled={busy}
                  onClick={() => connect(edit.source)}
                >
                  {label("Reconnect", "إعادة الربط")}
                </button>
              ) : null}
            </div>
          </div>
        )}
      </dialog>
    </section>
  );
}
