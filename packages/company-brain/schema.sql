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
