import { googleConfig, read } from "./google/auth";
import { cookies, headers } from "next/headers";
import { setup } from "../api/setup";
import { SetupScreen } from "./SetupScreen";
import "./setup.css";
import "./overview.css";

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
  searchParams: Promise<{ panel?: string; lang?: string | string[]; result?: string | string[] }>;
}) {
  const request = await headers();
  const { lang, result, panel } = await searchParams;
  const arabic = lang === "ar" || (lang !== "en" && /^ar\b/i.test(request.get("accept-language") ?? ""));
  const view = await setup()?.view(request).catch(() => undefined);
  const config = googleConfig();
  const account = config && view?.state !== "admin" ? await read(config, config.session, (await cookies()).get(config.session)?.value) : undefined;
  return <SetupScreen panel={typeof panel === "string" ? panel : undefined} google={!!config} email={typeof account?.email === "string" ? account.email : undefined} view={view} lang={arabic ? "ar" : "en"} result={typeof result === "string" ? result : ""} />;
}
