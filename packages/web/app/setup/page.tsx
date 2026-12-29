import { headers } from "next/headers";
import { setup } from "../api/setup";
import { SetupScreen } from "./SetupScreen";
import "./setup.css";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Set up Diraya · إعداد دراية",
  robots: { index: false, follow: false },
  // A no-referrer page sends Origin: null on the POST forms checked by the setup service.
  referrer: "same-origin",
};

export default async function SetupPage({
  searchParams,
}: {
  searchParams: Promise<{ lang?: string | string[]; result?: string | string[] }>;
}) {
  const request = await headers();
  const { lang, result } = await searchParams;
  const arabic = lang === "ar" || (lang !== "en" && /^ar\b/i.test(request.get("accept-language") ?? ""));
  const view = await setup()?.view(request).catch(() => undefined);
  return <SetupScreen view={view} lang={arabic ? "ar" : "en"} result={typeof result === "string" ? result : ""} />;
}
