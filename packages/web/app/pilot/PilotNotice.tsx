import "@fontsource/ibm-plex-sans-arabic/arabic-500.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-700.css";
import { ThemeToggle } from "../theme";
import styles from "./notice.module.css";

type Copy = {
  title: string;
  sections: [heading: string, body: string][];
  contact: string;
};

export function PilotNotice({ en, ar, related }: { en: Copy; ar: Copy; related: "privacy" | "terms" }) {
  return (
    <main className={styles.notice}>
      <div className={styles.masthead}>
        <img className={styles.mark} src="/diraya.svg" alt="" />
        <div>
          <a href="/" className={styles.brand}>
            <img src="/diraya.svg" alt="دراية" width="40" height="40" /> Diraya
          </a>
          <div className={styles.tools}>
            <a href="#ar" lang="ar" dir="rtl">العربية</a>
            <ThemeToggle />
          </div>
        </div>
      </div>
      <div className={styles.columns}>
        {[en, ar].map((copy) => {
          const arabic = copy === ar;
          const lang = arabic ? "ar" : "en";
          return (
            <article key={lang} id={lang} lang={lang} dir={arabic ? "rtl" : "ltr"} tabIndex={-1}>
              <p className={styles.label}>{arabic ? "تجربة داخلية بدعوة فقط" : "Internal trial · By invitation only"}</p>
              <h1>{copy.title}</h1>
              {copy.sections.map(([heading, body]) => (
                <section key={heading}>
                  <h2>{heading}</h2>
                  <p>{body}</p>
                </section>
              ))}
              <p className={styles.contact}>{copy.contact}</p>
              <a href={`/pilot/${related}#${lang}`}>
                {related === "terms"
                  ? (arabic ? "شروط الاستخدام" : "Terms of use")
                  : (arabic ? "إشعار الخصوصية" : "Privacy notice")}
              </a>
            </article>
          );
        })}
      </div>
    </main>
  );
}
