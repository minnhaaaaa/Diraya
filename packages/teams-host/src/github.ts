import type { GitHubConnection } from "@diraya/company-brain";

// Pilot only. A private host supplies a previously authorised GitHub user
// credential. Each request must still confirm its owner and repository.
export function pilotGitHub(tenant: string, read: () => string | undefined,
  request: typeof fetch = fetch): GitHubConnection {
  return {
    request,
    async grant(org, actor) {
      if (org !== tenant) return null;
      const raw = read();
      if (!raw) return null;
      let record;
      try { record = JSON.parse(raw); } catch { return null; }
      if (record?.tenant !== org || record.actor !== actor || record.optedIn !== true ||
          !Number.isSafeInteger(record.userId) || record.userId <= 0 ||
          typeof record.revision !== "string" || !record.revision ||
          typeof record.token !== "string" || !record.token.startsWith("ghu_") ||
          !Array.isArray(record.approved) || !Array.isArray(record.selected)) return null;
      const repositories = record.selected.filter((repo:unknown) =>
        typeof repo === "string" && record.approved.includes(repo));
      if (!repositories.length) return null;
      const response = await request("https://api.github.com/user", {
        headers: { Authorization:"Bearer " + record.token, Accept:"application/vnd.github+json" },
        redirect:"error",cache:"no-store",signal:AbortSignal.timeout(5000),
      });
      if (response.status !== 200 || (await response.json())?.id !== record.userId || read() !== raw) return null;
      return { tenant,actor,token:record.token,repositories,revision:JSON.stringify([record.userId,record.revision]) };
    },
  };
}
