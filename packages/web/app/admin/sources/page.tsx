import { AdminRail } from "../AdminRail";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import type { SourceCommand } from "../../../../company-brain/src/source-contract";
import { application } from "../../api/application";
import { Sources } from "./Sources";
import "./sources.css";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Diraya | Knowledge sources · مصادر المعرفة",
  robots: { index: false, follow: false },
};

export default async function SourcePage() {
  const page = await application()?.sources(await headers());
  if (page?.result.kind !== "list") notFound();
  const { admin, language } = page;

  async function submitAction(command: SourceCommand) {
    "use server";
    const request = await headers();
    // Next checks the origin against the host. Also reject requests missing an origin.
    const origin = request.get("origin");
    if (!origin || origin === "null") return null;
    const updated = await application()?.sources(request, { admin, command });
    return updated?.result ?? null;
  }

  return (
    <main className="ds-page" lang={language} dir={language === "ar" ? "rtl" : "ltr"}>
      <AdminRail ar={language === "ar"} sourcesUrl="#ds-title" />
      <Sources
        key={crypto.randomUUID()}
        initial={page.result}
        language={language}
        submitAction={submitAction}
      />
    </main>
  );
}
