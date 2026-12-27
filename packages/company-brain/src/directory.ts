import type { Database, Hit } from "./db.ts";
import type { Request } from "./types.ts";
import type { Relationship } from "./graph.ts";
import type { ReadView } from "./reading.ts";
import { selection } from "./sources.ts";

export type DirectoryPerson = Readonly<{
  source: "entra";
  objectId: string;
  employeeId: string;
  displayName: string;
}>;

type DirectoryScope = {
  tenant: string;
  resource: string;
  // The host checks the selected directory scope, the employee-code
  // namespace, purpose and every recipient before allowing this lookup.
  authorize: (request: Request, employeeId: string) => Promise<boolean>;
};
export type Directory = DirectoryScope & {
  lookup: (employeeId: string, reader: string) => Promise<DirectoryPerson | null>;
};

// Only delegated user tokens for this tenant. Never fall back to an app token.
export function entraDirectory(
  config: DirectoryScope & { delegated: (reader: string) => Promise<string> },
  request: typeof fetch = fetch,
): Directory {
  const { tenant, resource, authorize, delegated } = config;
  if (!tenant || !resource) throw new Error("Invalid directory scope");
  return {
    tenant,
    resource,
    authorize,
    async lookup(employeeId, reader) {
      if (
        !/^(?:[A-Z]{2,16}|[ء-غف-ي]{2,16})(?:-[0-9]{1,12}){1,3}$/u.test(employeeId) ||
        employeeId.length > 16
      )
        return null;
      const token = await delegated(reader);
      if (!token) return null;
      const url = new URL("https://graph.microsoft.com/v1.0/users");
      url.searchParams.set("$select", "id,employeeId,displayName");
      url.searchParams.set("$filter", "employeeId eq '" + employeeId + "'");
      url.searchParams.set("$top", "2");
      const response = await request(url, {
        headers: { Authorization: "Bearer " + token },
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) return null;
      const body = await response.json();
      if (!Array.isArray(body?.value) || body.value.length !== 1 || body["@odata.nextLink"]) return null;
      const row = body.value[0];
      if (
        row?.employeeId !== employeeId ||
        typeof row.id !== "string" ||
        !row.id.trim() ||
        typeof row.displayName !== "string" ||
        !row.displayName.trim()
      )
        return null;
      return { source: "entra", objectId: row.id, employeeId, displayName: row.displayName };
    },
  };
}

// Join live, after the graph has filtered all evidence. Nothing from this
// lookup is persisted, supplied to a model or used to grant permissions.
export async function linkPeople(
  db: Database,
  directory: Directory,
  view: ReadView,
  hits: Hit[],
  edges: Relationship[],
) {
  const people = edges
    .flatMap((edge) => [edge.subject, edge.object])
    .filter((n) => n.kind === "person" && n.id);
  if (!people.length) return edges;
  const active = () => selection(db, directory.tenant, "entra");
  const initial = await active();
  if (!initial.resources.includes(directory.resource)) return edges;
  async function permitted(id: string) {
    return (
      (await directory.authorize(view.request, id)) === true &&
      (await active()).revision === initial.revision &&
      (await view.connected("read"))
    );
  }
  const matches = new Map<string, DirectoryPerson>();
  // Bound fan-out even when a project has hundreds of participants.
  for (const id of [...new Set(people.map((p) => p.id!))].slice(0, 6)) {
    let match: DirectoryPerson | null = null;
    for (const reader of view.readers) {
      if (!(await permitted(id))) {
        match = null;
        break;
      }
      // Directory outages must not remove independently readable PDF facts.
      const result = await directory.lookup(id, reader).catch(() => null);
      if (
        !result ||
        result.employeeId !== id ||
        (match && (result.objectId !== match.objectId || result.displayName !== match.displayName))
      ) {
        match = null;
        break;
      }
      match = result;
    }
    if (match) matches.set(id, match);
  }
  for (const id of matches.keys()) if (!(await permitted(id))) matches.delete(id);
  if (!(await view.recheck(hits))) return [];
  if (!matches.size || (await active()).revision !== initial.revision) return edges;
  for (const person of people) {
    const match = matches.get(person.id!);
    if (match) person.directory = match;
  }
  return edges;
}
