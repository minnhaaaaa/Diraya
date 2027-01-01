import { createHash, randomUUID } from "node:crypto";
import type { AssignmentMemory, PrivateChat } from "./assignments.ts";
import { sourceLock, type SQL } from "./db.ts";
import { currentResearch, type ResearchEngine, type ResearchRef } from "./research.ts";
import type { Models, Request } from "./types.ts";
import { selection } from "./sources.ts";
import { answerProblem, readableText } from "./ranking.ts";
import {
  validateDestination,
  type DocumentConnector,
  type DocumentTarget,
  type DocumentDestination,
} from "./document-drive.ts";
import { wordDocument, checksum, type DocumentContent } from "./word.ts";

export type DocumentRequest = DocumentDestination & {
  intent: string;
  title: string;
  expiresAt: Date;
};
export type DocumentPreview = {
  operation: string;
  destination: DocumentDestination;
  content: DocumentContent;
  expiresAt: Date;
};
export type DocumentResult = {
  intent: string;
  operation: string;
  name: string;
  id: string;
  version: string;
  url: string;
};
export type DocumentOptions = {
  connector: DocumentConnector;
  authorize: (
    chat: PrivateChat,
    phase: "compose" | "preview" | "write" | "verify",
    source: Readonly<ResearchRef>,
    request: Readonly<DocumentRequest>,
    content: DocumentContent | null,
  ) => Promise<boolean>;
};
export type DocumentEngine = ResearchEngine & {
  models: Pick<Models, "generate" | "verify">;
  generate: (request: Request) => Promise<void>;
  permit: (text: string, kind?: "question" | "page") => Promise<boolean>;
};
type Row = {
  operation: string;
  binding: string;
  content: DocumentContent | null;
  digest: string;
  state: "pending" | "uncertain" | "verified" | "rejected" | "changed" | "superseded";
  item_id: string | null;
  item_version: string | null;
  expires_at: Date;
};
type Decision = { action: string; operation: string };
type Proof = Awaited<ReturnType<typeof currentResearch>>;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function requireDocument(ok: unknown): asserts ok {
  if (!ok) throw new Error("Document unavailable");
}

export function documents(engine: DocumentEngine, memory: AssignmentMemory, options: DocumentOptions) {
  const chat = memory.identity;
  const { tenant, actor, conversation } = chat;
  const { db } = engine;
  async function step(
    ref: ResearchRef,
    job: DocumentRequest,
    index: number,
    prior: readonly DocumentResult[],
    validate: () => Promise<void>,
    decision?: Decision,
    readOnly = false,
  ) {
    const { title, intent, expiresAt, drive, folder, name, replace } = structuredClone(job);
    const destination = { drive, folder, name, ...(replace ? { replace } : {}) };
    validateDestination(destination);
    requireDocument(
      !ref.version &&
        !ref.item &&
        job.title?.trim() &&
        title.length <= 256 &&
        !/[\x00-\x1f\p{Bidi_Control}]/u.test(title) &&
        expiresAt instanceof Date &&
        Number.isFinite(expiresAt.getTime()),
    );
    const proof = await currentResearch(engine, memory, ref);
    const { personal, approved } = proof;
    const declared = personal.brief.interpretation?.intent;
    requireDocument(
      approved.documentIntents?.[index] === intent &&
        (!declared || declared === "action" || declared === "deliverable"),
    );
    const selected = await selection(db, tenant, "sharepoint");
    requireDocument(selected.resources.includes(drive));
    const binding = hash([
      ref.id,
      ref.revision,
      ref.planRevision,
      actor,
      conversation,
      proof.fingerprint,
      selected.revision,
      index,
      intent,
      title,
      expiresAt,
      drive,
      folder,
      name,
      replace?.id,
      replace?.version,
      prior.map((d) => [d.operation, d.id, d.version, d.url]),
    ]);
    const values = [tenant, ref.id, intent, actor, conversation];
    async function load(sql: SQL) {
      const { rows } = await sql.query<Row>(
        "SELECT * FROM assignment_documents WHERE tenant=$1 AND assignment=$2 AND intent=$3 AND actor=$4 AND conversation=$5 AND (binding=$6 OR state NOT IN ('rejected','superseded')) ORDER BY (binding=$6) DESC LIMIT 1",
        [...values, binding],
      );
      return rows[0];
    }
    async function check(
      phase: Parameters<DocumentOptions["authorize"]>[1],
      content: DocumentContent | null,
      refresh = false,
    ) {
      await personal.check();
      if (refresh) {
        const fresh = await currentResearch(engine, memory, ref);
        requireDocument(fresh.fingerprint === proof.fingerprint);
      }
      await validate();
      requireDocument((await selection(db, tenant, "sharepoint")).revision === selected.revision);
      requireDocument(
        (await options.authorize(
          chat,
          phase,
          Object.freeze({ ...ref }),
          structuredClone(job),
          structuredClone(content),
        )) === true,
      );
      if (phase !== "verify") requireDocument(Date.now() < expiresAt.getTime());
      for (const text of [
        title,
        name,
        ...(content?.paragraphs.flatMap((p) => [p.text, p.quote, p.source]) ?? []),
      ])
        requireDocument(
          typeof text === "string" &&
            text.trim() &&
            (await engine.permit(text, "page")) &&
            (await personal.allowed(text)),
        );
    }
    async function locked<T>(fn: (sql: SQL) => Promise<T>) {
      return db.transaction(async (tx) => {
        await sourceLock(tx, tenant, true);
        await proof.lock(tx);
        requireDocument((await selection(tx, tenant, "sharepoint")).revision === selected.revision);
        return fn(tx);
      });
    }
    let row = await load(db);
    if (row && row.binding !== binding) {
      if (row.state !== "pending" || decision || readOnly) return { state: "changed" } as const;
      await locked(async (tx) => {
        const result = await tx.query(
          "UPDATE assignment_documents SET state='superseded',content=NULL WHERE tenant=$1 AND operation=$2 AND state='pending' RETURNING operation",
          [tenant, row!.operation],
        );
        requireDocument(result.rows.length === 1);
      });
      row = undefined;
    }
    if (!row) {
      requireDocument(!decision && !readOnly);
      const operation = randomUUID();
      await check("compose", null);
      // A lease shares the existing model budget with planning and mail.
      const reserve = async (question: string, content?: DocumentContent) => {
        const first = !content;
        requireDocument((await engine.permit(question, "question")) && (await personal.allowed(question)));
        await check("compose", content ?? null, true);
        await engine.generate(personal.request);
        await locked(async (tx) => {
          requireDocument(!(await load(tx)));
          const result = await tx.query(
            "UPDATE assignment_runs SET calls=calls+1,draft_token=$4,draft_until=least($5::timestamptz,clock_timestamp()+interval '5 minutes') WHERE tenant=$1 AND assignment=$2 AND signature=$3 AND actor=$6 AND calls<$7 AND attempt IS NULL AND " +
              (first
                ? "(draft_token IS NULL OR draft_until<=clock_timestamp())"
                : "draft_token=$4 AND draft_until>clock_timestamp()") +
              " RETURNING assignment",
            [tenant, ref.id, proof.identity.signature, operation, expiresAt, actor, approved.maxModelCalls],
          );
          requireDocument(result.rows.length === 1);
        });
      };
      try {
        const content = await compose(engine.models, proof, title, reserve);
        await check("preview", content, true);
        const digest = checksum(wordDocument(operation, content));
        row = await locked(async (tx) => {
          const released = await tx.query(
            "UPDATE assignment_runs SET draft_token=NULL,draft_until=NULL WHERE tenant=$1 AND assignment=$2 AND signature=$3 AND draft_token=$4 AND draft_until>clock_timestamp() RETURNING assignment",
            [tenant, ref.id, proof.identity.signature, operation],
          );
          requireDocument(released.rows.length === 1);
          const saved = await tx.query<Row>(
            "INSERT INTO assignment_documents(tenant,assignment,intent,actor,conversation,revision,operation,binding,state,content,digest,expires_at,drive) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9::jsonb,$10,$11,$12) RETURNING *",
            [...values, ref.revision, operation, binding, JSON.stringify(content), digest, expiresAt, drive],
          );
          return saved.rows[0];
        });
      } finally {
        await db.query(
          "UPDATE assignment_runs SET draft_token=NULL,draft_until=NULL WHERE tenant=$1 AND assignment=$2 AND draft_token=$3",
          [tenant, ref.id, operation],
        );
      }
    }
    requireDocument(row && row.binding === binding);
    const { operation, content, digest } = row;
    const target: DocumentTarget = { ...destination, tenant, actor, operation };
    if (row.state === "rejected" || row.state === "changed" || row.state === "superseded")
      return { state: row.state } as const;
    if (row.state === "pending") {
      const invalidate = () =>
        db.query(
          "UPDATE assignment_documents SET state='superseded',content=NULL WHERE tenant=$1 AND operation=$2 AND state='pending' AND binding=$3",
          [tenant, operation, binding],
        );
      if (Date.now() >= row.expires_at.getTime() || row.expires_at.getTime() !== expiresAt.getTime()) {
        await invalidate();
        return { state: "superseded" } as const;
      }
      requireDocument(content && !readOnly);
      const bytes = wordDocument(operation, content);
      requireDocument(checksum(bytes) === digest);
      if (!decision) {
        await check("preview", content);
        return { state: "approval", preview: { operation, destination, content, expiresAt } } as const;
      }
      requireDocument(
        decision.operation === operation && ["approveDocument", "rejectDocument"].includes(decision.action),
      );
      const reject = decision.action === "rejectDocument";
      if (!reject) {
        try {
          await check("verify", null);
          await check("write", content, true);
        } catch (error) {
          // The old approval cannot be replayed later if permission returns.
          await invalidate();
          throw error;
        }
      }
      const claimed = await locked(async (tx) =>
        tx.query(
          "UPDATE assignment_documents SET content=NULL,state=$3,decided_at=clock_timestamp() WHERE tenant=$1 AND operation=$2 AND binding=$4 AND state='pending' AND expires_at>clock_timestamp() RETURNING operation",
          [tenant, operation, reject ? "rejected" : "uncertain", binding],
        ),
      );
      requireDocument(claimed.rows.length === 1);
      if (reject) return { state: "rejected" } as const;
      try {
        await check("write", content, true);
        await options.connector.write(structuredClone(target), bytes, new Date(expiresAt), () =>
          check("write", content, true),
        );
      } catch {
        /* A timeout cannot authorise a second write. */
      }
    }
    if (decision) requireDocument(decision.action === "approveDocument" && decision.operation === operation);
    await check("verify", null);
    const found = await options.connector.read(structuredClone(target)).catch(() => null);
    if (!found) return { state: "uncertain" } as const;
    const url = new URL(found.url);
    requireDocument(
      url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        found.id &&
        found.version &&
        (await engine.permit(found.url)) &&
        (await personal.allowed(found.url)),
    );
    const matches =
      found.digest === digest && (!replace || (replace.id === found.id && replace.version !== found.version));
    await check("verify", null, true);
    const result = await locked(async (tx) =>
      tx.query<Row>(
        "UPDATE assignment_documents SET state=CASE WHEN state='changed' OR NOT $3::boolean OR (item_id IS NOT NULL AND (item_id<>$4 OR item_version<>$5)) THEN 'changed' ELSE 'verified' END,item_id=coalesce(item_id,$4),item_version=coalesce(item_version,$5),checked_at=clock_timestamp() WHERE tenant=$1 AND operation=$2 AND state IN ('uncertain','verified','changed') RETURNING *",
        [tenant, operation, matches, found.id, found.version],
      ),
    );
    if (result.rows[0]?.state !== "verified") return { state: "changed" } as const;
    return {
      state: "verified",
      receipt: { intent, operation, name, id: found.id, version: found.version, url: found.url },
    } as const;
  }
  return { step };
}

async function compose(
  models: DocumentEngine["models"],
  proof: Proof,
  title: string,
  reserve: (question: string, content?: DocumentContent) => Promise<void>,
) {
  const { brief } = proof.personal;
  const question = [title, brief.objective, ...brief.constraints].map(readableText).join("\n");
  await reserve(question);
  const claims = await models.generate(
    question,
    proof.passages.map((text, i) => ({ id: i + 1, text })),
  );
  requireDocument(Array.isArray(claims) && claims.length && claims.length <= 8);
  const paragraphs = claims.map(({ statement, quote, evidence }) => {
    const page = proof.citations[evidence - 1];
    requireDocument(
      page &&
        Number.isSafeInteger(evidence) &&
        typeof quote === "string" &&
        quote.trim() &&
        page.quote.includes(quote) &&
        typeof statement === "string" &&
        statement.trim() &&
        !answerProblem(question, statement, quote),
    );
    const source =
      page.source && !page.attachment
        ? { gmail: "Gmail", teams: "Teams", teamsChannels: "Teams", teamsMeetings: "Teams meetings", slack: "Slack", github: "GitHub", outlook: "Outlook" }[page.source]
        : page.title + " · " + page.page + " · " + page.version;
    return { text: statement, quote, source };
  });
  await reserve(question, { title, paragraphs });
  const review = await models.verify(
    question,
    paragraphs.map((p) => ({ statement: p.text, quote: p.quote })),
  );
  requireDocument(
    Array.isArray(review) && review.length === claims.length && review.every((v) => v === true),
  );
  return { title, paragraphs };
}
