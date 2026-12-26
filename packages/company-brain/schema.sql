CREATE EXTENSION IF NOT EXISTS vector;

-- One approved SharePoint document library per connection. Change the generation
-- when reconnecting so an old worker cannot commit to a newly authorised source.
CREATE TABLE IF NOT EXISTS brain_sources (
  tenant text NOT NULL,
  drive text NOT NULL,
  generation uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  space text NOT NULL,
  cursor_url text,
  sync_revision bigint NOT NULL DEFAULT 0,
  synced_at timestamptz,
  PRIMARY KEY (tenant, drive)
);

-- A grant can remain valid while a later scan fails. Keep the timestamp
-- of the last complete scan and never store raw provider errors.
ALTER TABLE brain_sources ADD COLUMN IF NOT EXISTS scan_state text NOT NULL DEFAULT 'idle'
  CHECK (scan_state IN ('idle','syncing','failed'));

CREATE TABLE IF NOT EXISTS brain_files (
  generation uuid NOT NULL REFERENCES brain_sources(generation) ON DELETE CASCADE,
  item text NOT NULL,
  etag text NOT NULL,
  revision uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','indexed','partial','unreadable')),
  attempts integer NOT NULL DEFAULT 0,
  retry_at timestamptz NOT NULL DEFAULT now(),
  indexed_at timestamptz,
  PRIMARY KEY (generation, item)
);

CREATE TABLE IF NOT EXISTS brain_chunks (
  revision uuid NOT NULL REFERENCES brain_files(revision) ON DELETE CASCADE,
  ordinal integer NOT NULL,
  page integer NOT NULL CHECK (page > 0),
  passage text NOT NULL,
  keywords tsvector NOT NULL,
  embedding vector NOT NULL,
  PRIMARY KEY (revision, ordinal)
);
CREATE INDEX IF NOT EXISTS brain_keywords ON brain_chunks USING gin(keywords);

-- A passage can mention several records. A shared ID is a lookup path only.
-- The index follows the lifetime of each revision, including existing PDFs.
-- Fold Arabic and Persian digits, hyphen variants and bidi formatting marks.
CREATE OR REPLACE FUNCTION brain_record_ids(body text) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT ARRAY(
    SELECT DISTINCT parts[1] COLLATE "C"
    FROM regexp_matches(
      translate(body,
        U&'٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹\2010\2011\061C\200E\200F\202A\202B\202C\202D\202E\2066\2067\2068\2069',
        '01234567890123456789--') COLLATE "C",
      '(?<![a-zA-Z0-9ء-ي_/@=.-])((?:[A-Z]{2,16}|[ء-غف-ي]{2,16})(?:-[0-9]{1,12}){1,3})(?![a-zA-Z0-9ء-ي_/@=-]|\.[a-zA-Z0-9])',
      'g') AS hits(parts)
    ORDER BY 1
  )
$$;
CREATE INDEX IF NOT EXISTS brain_record_mentions ON brain_chunks USING gin (brain_record_ids(passage));

-- The most recent revision is the active selection. An empty selection records
-- a disconnect and keeps a previous worker from re-enabling a removed drive.
CREATE TABLE IF NOT EXISTS brain_source_changes (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant text NOT NULL,
  source text NOT NULL,
  revision uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  resources text[] NOT NULL,
  actor text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS brain_latest_source_change
  ON brain_source_changes (tenant,source,sequence DESC);

CREATE TABLE IF NOT EXISTS brain_source_reviews (
  tenant text NOT NULL,
  actor text NOT NULL,
  source text NOT NULL,
  token uuid NOT NULL DEFAULT gen_random_uuid(),
  revision text NOT NULL,
  resources text[] NOT NULL,
  removed text[] NOT NULL,
  files integer NOT NULL,
  assignments integer NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now()+interval '10 minutes',
  PRIMARY KEY (tenant,actor,source)
);
