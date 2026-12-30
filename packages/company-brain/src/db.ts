import type { Pool } from "pg";
import type { Delta, FileRef, Scope, Models } from "./types.ts";
import { keywords, type Passage } from "./ranking.ts";

export interface SQL {
  query<T extends Record<string, unknown>>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>;
}
export interface Database extends SQL {
  transaction<T>(run: (tx: SQL) => Promise<T>): Promise<T>;
}

// Combine simultaneous checks only until the read starts. A caller arriving
// during the I/O or after a revocation always starts a new read.
export function coalesceChecks<T, K = void>(read: (key: K) => Promise<T>) {
  const queued = new Map<K, Promise<T>>();
  return (key: K) => {
    const existing = queued.get(key);
    if (existing) return existing;
    const next = Promise.resolve().then(() => {
      queued.delete(key);
      return read(key);
    });
    queued.set(key, next);
    return next;
  };
}

export function embeddingSpace(models: Pick<Models, "space" | "dimensions">) {
  if (
    !models.space ||
    !Number.isInteger(models.dimensions) ||
    models.dimensions < 1 ||
    models.dimensions > 16000
  )
    throw new Error("Invalid Company Brain configuration");
  return JSON.stringify([models.space, models.dimensions, "paragraph-v2"]);
}

// Coordinate the first admin save with legacy library setup and assignment
// writes. Shared locks allow unrelated questions in the same tenant to proceed.
export async function sourceLock(tx: SQL, tenant: string, shared = false) {
  const lock = shared ? "pg_advisory_xact_lock_shared" : "pg_advisory_xact_lock";
  await tx.query(`SELECT ${lock}(hashtextextended($1,0))`, ["diraya:sources:" + tenant]);
}

export function postgres(pool: Pool): Database {
  return {
    query: (sql, values) => pool.query(sql, values),
    async transaction(run) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await run(client);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

type Source = { generation: string; cursor_url: string | null; sync_revision: string; space: string };
export type FileRow = FileRef & { revision: string };
export type Hit = Candidate & {
  page: number;
  passage: string;
  partial: boolean;
  recordIds: string[];
};

export async function current(db: SQL, scope: Scope, space: string) {
  const { rows } = await db.query<Source>(
    "SELECT generation, cursor_url, sync_revision, space FROM brain_sources WHERE tenant=$1 AND drive=$2",
    [scope.tenant, scope.drive],
  );
  if (rows[0] && rows[0].space !== space)
    throw new Error("Embedding model or passage format changed. Reindex required.");
  return rows[0];
}

// Commit the cursor with the pending revisions. A restart cannot skip a file.
export async function applyDelta(db: Database, source: Source, delta: Delta) {
  await db.transaction(async (tx) => {
    const updated = await tx.query(
      `UPDATE brain_sources SET cursor_url=$1, sync_revision=sync_revision+1,
          synced_at=CASE WHEN $2 THEN synced_at ELSE now() END,
          scan_state=CASE WHEN $2 THEN 'syncing' ELSE 'idle' END
       WHERE generation=$3 AND sync_revision=$4 RETURNING generation`,
      [delta.cursor, delta.more, source.generation, source.sync_revision],
    );
    if (!updated.rows.length) throw new Error("Source changed during sync");
    for (const change of new Map(delta.changes.map((c) => [c.item, c])).values()) {
      await storeChange(tx, source, change);
    }
  });
}

async function storeChange(tx: SQL, source: Source, change: Delta["changes"][number]) {
  const key = [source.generation, change.item];
  if ("deleted" in change) {
    await tx.query("DELETE FROM brain_files WHERE generation=$1 AND item=$2", key);
  } else {
    // Remove superseded evidence before scheduling replacement OCR or embeddings.
    const { rows } = await tx.query<{ file_id: string }>(
      "DELETE FROM brain_files WHERE generation=$1 AND item=$2 AND etag<>$3 RETURNING file_id",
      [...key, change.etag],
    );
    await tx.query(
      `INSERT INTO brain_files(generation,item,etag,file_id)
           VALUES ($1,$2,$3,coalesce($4::uuid,gen_random_uuid())) ON CONFLICT (generation,item) DO NOTHING`,
      [...key, change.etag, rows[0]?.file_id ?? null],
    );
  }
}

// A foreground lookup may bring an approved PDF forward in the index queue.
// Never move the delta cursor or overwrite a concurrent scan or lookup.
export async function prioritizeFile(
  db: Database,
  scope: Scope,
  space: string,
  file: FileRef,
  check: () => Promise<boolean>,
) {
  const source = await current(db, scope, space);
  if (!source) return;
  const read = async (sql: SQL) =>
    (
      await sql.query<{ revision: string; etag: string; status: string }>(
        "SELECT revision,etag,status FROM brain_files WHERE generation=$1 AND item=$2",
        [source.generation, file.item],
      )
    ).rows[0];
  const prior = await read(db);
  if (prior?.etag === file.etag && prior.status !== "pending") return;
  if (!(await check())) return;
  return db.transaction(async (tx) => {
    await sourceLock(tx, scope.tenant, true);
    const locked = await tx.query(
      "SELECT 1 FROM brain_sources WHERE generation=$1 AND sync_revision=$2 FOR UPDATE",
      [source.generation, source.sync_revision],
    );
    if (!locked.rows.length || (await read(tx))?.revision !== prior?.revision) return;
    // Fence older delta responses without advancing the Graph cursor.
    if (prior?.etag !== file.etag)
      await tx.query("UPDATE brain_sources SET sync_revision=sync_revision+1 WHERE generation=$1", [
        source.generation,
      ]);
    await storeChange(tx, source, file);
    const saved = await read(tx);
    if (saved?.etag === file.etag && saved.status === "pending") return saved.revision;
  });
}

export async function savePassages(
  db: Database,
  revision: string,
  chunks: Passage[],
  vectors: number[][],
  partial: boolean,
) {
  return db.transaction(async (tx) => {
    const status = chunks.length ? (partial ? "partial" : "indexed") : "unreadable";
    const result = await tx.query(
      `UPDATE brain_files SET status=$2, indexed_at=now()
       WHERE revision=$1 AND status='pending' RETURNING revision`,
      [revision, status],
    );
    if (!result.rows.length) return "stale" as const;
    for (let start = 0; start < chunks.length; start += 32) {
      const batch = chunks.slice(start, start + 32).map(({ page, text }, i) => ({
        ordinal: start + i,
        page,
        passage: text,
        keywords: keywords(text).join(" "),
        embedding: JSON.stringify(vectors[start + i]),
      }));
      await tx.query(
        `INSERT INTO brain_chunks (revision,ordinal,page,passage,keywords,embedding)
        SELECT $1, ordinal, page, passage, to_tsvector('english',keywords), embedding::vector
        FROM jsonb_to_recordset($2::jsonb) AS x(
          ordinal integer, page integer, passage text, keywords text, embedding text)`,
        [revision, JSON.stringify(batch)],
      );
    }
    return status;
  });
}

// Keep the text out of candidate lists. Fetch it only after live audience checks.
export type Candidate = FileRow & { ordinal: number; generation: string };
export type Generations = string | readonly string[];
export function generationIds(input: Generations) {
  return typeof input === "string" ? [input] : input;
}
export function key(c: Candidate) {
  return c.revision + ":" + c.ordinal;
}

// Hold the source lock during this transaction to serialise updates with
// admin withdrawal. Require every dependency to still exist in this tenant.
export async function evidenceDrives(tx: SQL, tenant: string, keys: string[]) {
  const ids = [...new Set(keys)];
  if (!ids.length) return [];
  const { rows } = await tx.query<{ drive: string }>(
    `
    SELECT s.drive FROM brain_sources s JOIN brain_files f USING(generation)
    JOIN brain_chunks c USING(revision)
    WHERE s.tenant=$1 AND (c.revision::text||':'||c.ordinal::text)=ANY($2::text[])
    FOR SHARE OF f`,
    [tenant, ids],
  );
  if (rows.length !== ids.length) throw new Error("Assignment unavailable");
  return [...new Set(rows.map((row) => row.drive))];
}

// One candidate per matching document. The caller must check delegated
// access before loading a passage or using any relationship for ranking.
export async function recordMatches(db: SQL, generation: Generations, vector: number[], origin: Hit) {
  const { rows } = await db.query<Candidate>(
    `SELECT generation,item,etag,revision,ordinal FROM (
       SELECT DISTINCT ON (f.revision) f.generation,f.item,f.etag,f.revision,c.ordinal,c.embedding <=> $2::vector AS distance
       FROM brain_files f JOIN brain_chunks c USING(revision)
       WHERE f.generation=ANY($1::uuid[]) AND f.revision<>$4 AND brain_record_ids(c.passage) && $3::text[]
       ORDER BY f.revision,distance,c.ordinal
     ) matches
     ORDER BY row_number() OVER (PARTITION BY generation ORDER BY distance,item),
       distance,item,array_position($1::uuid[],generation) LIMIT 12`,
    [generationIds(generation), JSON.stringify(vector), origin.recordIds, origin.revision],
  );
  return rows;
}

export async function rank(
  db: SQL,
  generation: Generations,
  question: string,
  vector: number[],
  graph = false,
) {
  const words = [...new Set(keywords(question))].slice(0, 64);
  // Apply an explicit record filter to all rankings before LIMIT. A missing
  // or inaccessible record must not silently fall back to a similar number.
  const ids = /[-\u2010\u2011]/u.test(question)
    ? (await db.query<{ ids: string[] }>("SELECT brain_record_ids($1) AS ids", [question])).rows[0]!.ids
    : [];
  const filter = ids.length ? ids : null;
  // For an explicit code, give each linked library a turn before a second
  // copy from the same library. All SQL fragments below are fixed strings.
  const order = (column: string, ranking: string) => {
    const round =
      filter && generationIds(generation).length > 1
        ? `row_number() OVER (PARTITION BY ${column} ORDER BY ${ranking}),`
        : "";
    return `ORDER BY ${round}${ranking}, array_position($1::uuid[],${column}) LIMIT 60`;
  };
  const semanticOrder = order("f.generation", "c.embedding <=> $2::vector, f.item, c.ordinal");
  const base = `SELECT f.generation, f.item, f.etag, f.revision, c.ordinal
      FROM brain_files f JOIN brain_chunks c ON c.revision=f.revision
      WHERE f.generation=ANY($1::uuid[]) AND ($3::text[] IS NULL OR brain_record_ids(c.passage) && $3)`;
  const [lexical, semantic, relationships] = await Promise.all([
    // Inverse document frequency keeps common terms from dominating a specific one.
    words.length
      ? db.query<Candidate>(
          `
      WITH corpus AS (
        SELECT count(*) AS n FROM brain_files f JOIN brain_chunks c USING(revision)
        WHERE f.generation=ANY($1::uuid[])
      ), matches AS (
        SELECT f.generation, f.item, f.etag, f.revision, c.ordinal, l.lexeme,
               cardinality(l.positions) AS tf, count(*) OVER (PARTITION BY l.lexeme) AS df
        FROM brain_files f JOIN brain_chunks c USING(revision)
        CROSS JOIN LATERAL unnest(c.keywords) AS l
        WHERE f.generation=ANY($1::uuid[]) AND c.keywords @@ to_tsquery('english',$2)
          AND ($4::text[] IS NULL OR brain_record_ids(c.passage) && $4)
          AND l.lexeme=ANY(tsvector_to_array(to_tsvector('english',$3)))
      )
      SELECT generation,item, etag, revision, ordinal FROM matches CROSS JOIN corpus
      GROUP BY generation,item, etag, revision, ordinal
      ${order("generation", "sum(ln((n+1.0)/(df+0.5)) * tf/(tf+1.2)) DESC, item, ordinal")}`,
          [generationIds(generation), words.join(" | "), words.join(" "), filter],
        )
      : { rows: [] },
    db.query<Candidate>(
      base +
        `
      ${semanticOrder}`,
      [generationIds(generation), JSON.stringify(vector), filter],
    ),
    // A verified relationship can vote for its source passage. No extracted
    // assertion, name or relationship is sent to the answering model.
    graph
      ? db.query<Candidate>(
          `SELECT f.generation, f.item,f.etag,c.revision,c.ordinal
       FROM brain_files f JOIN brain_chunks c USING(revision)
       WHERE f.generation=ANY($1::uuid[]) AND EXISTS (
         SELECT 1 FROM brain_relationships r WHERE r.revision=c.revision AND r.ordinal=c.ordinal
         AND (r.subject_id=ANY($3::text[]) OR r.object_id=ANY($3::text[])
           OR ($3 IS NULL AND (strpos(lower($4),lower(r.subject_label))>0
                           OR strpos(lower($4),lower(r.object_label))>0))))
       ${semanticOrder}`,
          [generationIds(generation), JSON.stringify(vector), filter, question],
        )
      : { rows: [] },
  ]);
  return { lists: [lexical.rows, semantic.rows, relationships.rows], recordIds: ids };
}

// Resolve saved chunk keys without reading page text before delegated access checks.
export async function savedCandidates(db: SQL, generation: Generations, ids: string[]) {
  const { rows } = await db.query<Candidate>(
    `SELECT f.generation, f.item, f.etag, f.revision, c.ordinal
     FROM brain_files f JOIN brain_chunks c ON c.revision=f.revision
     WHERE f.generation=ANY($1::uuid[]) AND (c.revision::text || ':' || c.ordinal::text)=ANY($2::text[])`,
    [generationIds(generation), ids],
  );
  return rows;
}

export async function loadPassages(db: SQL, generation: Generations, ids: string[]) {
  const { rows } = await db.query<Hit>(
    `
    SELECT f.generation, f.item, f.etag, f.revision, f.status='partial' AS partial, c.ordinal, c.page, c.passage,
           brain_record_ids(c.passage) AS "recordIds"
    FROM brain_files f JOIN brain_chunks c ON c.revision=f.revision
    WHERE f.generation=ANY($1::uuid[]) AND (c.revision::text || ':' || c.ordinal::text)=ANY($2::text[])`,
    [generationIds(generation), ids],
  );
  const byId = new Map(rows.map((row) => [key(row), row]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}
