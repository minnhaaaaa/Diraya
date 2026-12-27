-- Private assignments survive a library disconnect. Only the verified owner and
-- original personal conversation can resume this first implementation.
CREATE TABLE IF NOT EXISTS assignments (
  tenant text NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  conversation text NOT NULL,
  start_activity text NOT NULL,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  PRIMARY KEY (tenant, id),
  UNIQUE (tenant, owner_id, conversation, start_activity)
);

-- One row per accepted instruction. Only the claim and outcome of a pending
-- question can change. Evidence keys point to the versioned company index.
CREATE TABLE IF NOT EXISTS assignment_revisions (
  tenant text NOT NULL,
  assignment uuid NOT NULL,
  revision bigint NOT NULL,
  activity text NOT NULL,
  objective text NOT NULL,
  constraints text[] NOT NULL,
  completion_check text NOT NULL,
  purpose text NOT NULL,
  waiting_for text,
  drive text,
  question text,
  created_at timestamptz NOT NULL DEFAULT now(),
  attempt uuid,
  lease_until timestamptz,
  checked_at timestamptz,
  evidence text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant, assignment, revision),
  UNIQUE (tenant, assignment, activity),
  FOREIGN KEY (tenant, assignment) REFERENCES assignments(tenant, id) ON DELETE CASCADE,
  CHECK ((drive IS NULL) = (question IS NULL)),
  CHECK (waiting_for IS NULL OR attempt IS NULL),
  CHECK ((attempt IS NULL) = (lease_until IS NULL)),
  CHECK (attempt IS NULL OR (question IS NOT NULL AND checked_at IS NULL)),
  CHECK (checked_at IS NOT NULL OR cardinality(evidence) = 0)
);

-- Withdrawing a library stops its dependent question even if a later admin
-- reconnects the same drive. A fresh question requires a new instruction.
ALTER TABLE assignment_revisions ADD COLUMN IF NOT EXISTS source_withdrawn boolean NOT NULL DEFAULT false;
-- Map a cited chunk key to the authorised chunk that led to it. Store no
-- record identifiers, document metadata or excerpts in assignment history.
ALTER TABLE assignment_revisions ADD COLUMN IF NOT EXISTS evidence_origins jsonb NOT NULL DEFAULT '{}';
-- A saved answer can depend on a second library, including a reference
-- that led to the cited document. Preserve this even after a PDF is deleted.
ALTER TABLE assignment_revisions ADD COLUMN IF NOT EXISTS evidence_drives text[] NOT NULL DEFAULT '{}';
-- Opaque citations whose authority, as well as readability, must still hold.
ALTER TABLE assignment_revisions ADD COLUMN IF NOT EXISTS evidence_preferred text[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS assignment_source ON assignment_revisions(tenant,drive) WHERE drive IS NOT NULL;
