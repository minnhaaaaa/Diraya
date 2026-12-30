-- Once, in the separate control database. Never in a customer database.
CREATE TABLE IF NOT EXISTS diraya_enrolments (
  tenant uuid PRIMARY KEY,
  organisation text NOT NULL,
  version integer NOT NULL DEFAULT 0,
  phase text NOT NULL DEFAULT 'draft' CHECK (phase IN ('draft','queued','provisioning','active','failed')),
  envelope text,
  lease uuid,
  until_at timestamptz,
  app_seen timestamptz,
  worker_seen timestamptz,
  changed_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((phase='draft') = (version=0)),
  CHECK ((phase='draft') = (envelope IS NULL)),
  CHECK ((phase='provisioning') = (lease IS NOT NULL AND until_at IS NOT NULL))
);
REVOKE ALL ON diraya_enrolments FROM PUBLIC;

-- Reapply to upgrade an existing registry. IDs, intent and paging tokens
-- stay inside the encrypted organisation envelope.
ALTER TABLE diraya_enrolments ADD COLUMN IF NOT EXISTS install_after timestamptz;
ALTER TABLE diraya_enrolments ADD COLUMN IF NOT EXISTS install_ticket uuid;
-- Per-employee offline consent is independent of installation checkpoints.
ALTER TABLE diraya_enrolments ADD COLUMN IF NOT EXISTS watch_grants jsonb NOT NULL DEFAULT '{}';
