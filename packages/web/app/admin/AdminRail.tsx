import {
  SquaresFour, Stack, ChatCircleDots, Buildings, Users, CreditCard, FileText,
  Pulse, SlidersHorizontal, User, ShieldCheck,
} from "@phosphor-icons/react/dist/ssr";
import "@fontsource/ibm-plex-sans-arabic/arabic-400.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-500.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-600.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-700.css";
import { ThemeToggle } from "../theme";
import "./admin.css";

const groups = [
  ["Organisation", "المؤسسة", [
    ["settings", "General", "عام", Buildings],
    ["team", "Team", "الفريق", Users],
    ["billing", "Billing", "الفوترة", CreditCard],
    ["legal", "Legal", "المستندات القانونية", FileText],
    ["usage", "Usage", "الاستخدام", Pulse],
    ["advanced", "Advanced", "متقدم", SlidersHorizontal],
  ]],
  ["Personal", "شخصي", [
    ["account", "Account", "الحساب", User],
    ["security", "Security", "الأمان", ShieldCheck],
  ]],
] as const;

export function AdminRail({ ar, sourcesUrl, children, panel, guest }: {
  ar: boolean; sourcesUrl?: string; children?: React.ReactNode; panel?: string; guest?: boolean;
}) {
  const base = ar ? "/setup?lang=ar" : "/setup?lang=en";
  const current = sourcesUrl === "#ds-title" ? "sources" : panel || "overview";
  const link = (id: string, title: string, Icon: typeof Stack, href = base + "&panel=" + id) =>
    <a key={id} aria-current={current === id ? "page" : undefined} href={href}>
      <Icon aria-hidden />{title}
    </a>;
  return (
    <aside className="admin-rail">
      <a className="admin-logo" href="/" dir="ltr">
        <img src="/diraya.svg" width="38" height="38" alt="دراية" /> Diraya
      </a>
      {current === "sources" && <div className="rail-theme"><ThemeToggle ar={ar} /></div>}
      {children ?? (
        <div role="navigation" aria-label={ar ? "إدارة المؤسسة" : "Administration"}>
          {link("overview", guest ? (ar ? "رجوع" : "Back") : (ar ? "نظرة عامة" : "Overview"), SquaresFour, base)}
          {link("playground", ar ? "التجربة" : "Playground", ChatCircleDots)}
          {sourcesUrl && link("sources", ar ? "مصادر المعرفة" : "Knowledge sources", Stack, sourcesUrl)}
          {!guest && groups.map(([en, arabic, items]) =>
            <div className="rail-group" key={en}>
              <span>{ar ? arabic : en}</span>
              {items.map(([id, label, translated, icon]) => link(id, ar ? translated : label, icon))}
            </div>)}
        </div>
      )}
    </aside>
  );
}
