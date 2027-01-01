-- Only the verified owner in the original personal conversation can open
-- private assignment memory. A group gets a separate, explicit projection.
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

-- Hold a private Teams turn across lookup, planning, approval and receipt.
-- Expiry permits recovery after a host exits. Never hold a SQL transaction over Graph.
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS turn_token uuid;
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS turn_until timestamptz;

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
-- A pending opening has a private delivery receipt, never an executable
-- revision. Only validated role labels travel with the accepted brief.
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS intake jsonb;
ALTER TABLE assignment_revisions ADD COLUMN IF NOT EXISTS interpretation jsonb;
-- Map a cited chunk key to the authorised chunk that led to it. Store no
-- record identifiers, document metadata or excerpts in assignment history.
ALTER TABLE assignment_revisions ADD COLUMN IF NOT EXISTS evidence_origins jsonb NOT NULL DEFAULT '{}';
-- A saved answer can depend on a second library, including a reference
-- that led to the cited document. Preserve this even after a PDF is deleted.
ALTER TABLE assignment_revisions ADD COLUMN IF NOT EXISTS evidence_drives text[] NOT NULL DEFAULT '{}';
-- Opaque citations whose authority, as well as readability, must still hold.
ALTER TABLE assignment_revisions ADD COLUMN IF NOT EXISTS evidence_preferred text[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS assignment_source ON assignment_revisions(tenant,drive) WHERE drive IS NOT NULL;

-- A preview contains no private instructions. Confirmation binds the same
-- assignment revision to exactly one verified Teams group and audience.
CREATE TABLE IF NOT EXISTS assignment_invitations (
  tenant text NOT NULL,
  assignment uuid NOT NULL,
  revision bigint NOT NULL,
  version bigint NOT NULL,
  token uuid NOT NULL DEFAULT gen_random_uuid(),
  destination text NOT NULL,
  audience text[] NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  PRIMARY KEY (tenant,assignment),
  UNIQUE (tenant,token),
  FOREIGN KEY (tenant,assignment,revision) REFERENCES assignment_revisions ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS assignment_groups (
  tenant text NOT NULL,
  assignment uuid NOT NULL,
  revision bigint NOT NULL,
  version bigint NOT NULL CHECK (version > 0),
  destination text NOT NULL,
  audience text[] NOT NULL CHECK (cardinality(audience) >= 2),
  lead text NOT NULL CHECK (lead = ANY(audience)),
  status text NOT NULL CHECK (status IN ('active','paused','cancelled')),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant,assignment),
  FOREIGN KEY (tenant,assignment,revision) REFERENCES assignment_revisions ON DELETE CASCADE
);

-- Deduplicate host activities. The shared timeline below is cleared on audience change.
CREATE TABLE IF NOT EXISTS assignment_group_events (
  tenant text NOT NULL,
  assignment uuid NOT NULL,
  actor text NOT NULL,
  activity text NOT NULL,
  action text NOT NULL,
  fingerprint text NOT NULL,
  version bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant,assignment,actor,activity),
  FOREIGN KEY (tenant,assignment) REFERENCES assignment_groups ON DELETE CASCADE
);

-- Only opaque passage keys and a fingerprint of the approved preview survive.
-- An audience change clears proposals and published references together.
CREATE TABLE IF NOT EXISTS assignment_findings (
  tenant text NOT NULL,
  assignment uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  version bigint NOT NULL,
  actor text NOT NULL,
  personal_chat text NOT NULL,
  passage text NOT NULL,
  origin text,
  preferred text[] NOT NULL,
  drives text[] NOT NULL,
  fingerprint text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  shared_at timestamptz,
  PRIMARY KEY (tenant,assignment,id),
  FOREIGN KEY (tenant,assignment) REFERENCES assignment_groups ON DELETE CASCADE
);

-- Store the approved range, never a copy of an employee's mail.
ALTER TABLE assignment_findings ADD COLUMN IF NOT EXISTS mail_excerpt jsonb;

-- Group instructions belong only to the confirmed audience. The private
-- assignment revision stays with the original owner.
ALTER TABLE assignment_groups ADD COLUMN IF NOT EXISTS shared_objective text;
ALTER TABLE assignment_group_events ADD COLUMN IF NOT EXISTS summary_action text;
ALTER TABLE assignment_group_events ADD COLUMN IF NOT EXISTS work_id uuid;
-- Only group turns and reviewed work. Never store a private transcript, model
-- answer or mailbox body. The Teams receipt identifies the original answer.
ALTER TABLE assignment_group_events ADD COLUMN IF NOT EXISTS history jsonb;
ALTER TABLE assignment_group_events ADD COLUMN IF NOT EXISTS timeline_id uuid NOT NULL DEFAULT gen_random_uuid();
-- Recover only surviving approved references from older installations.
-- A published finding records its pre-publication version.
UPDATE assignment_group_events e
SET history=jsonb_build_object('findings',jsonb_build_array(f.id))
FROM assignment_findings f
WHERE e.tenant=f.tenant AND e.assignment=f.assignment AND e.actor=f.actor
  AND e.action='publish' AND e.history IS NULL AND e.version=f.version+1 AND f.shared_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS assignment_timeline
  ON assignment_group_events(tenant,assignment,created_at,actor,activity)
  WHERE history IS NOT NULL OR summary_action IS NOT NULL;
CREATE INDEX IF NOT EXISTS assignment_recent_changes
  ON assignment_group_events(tenant,assignment,version DESC) WHERE summary_action IS NOT NULL;

-- A dependency can only point to existing work in this assignment.
-- Withdrawal removes the work derived from a finding, including descendants.
CREATE TABLE IF NOT EXISTS assignment_work (
  tenant text NOT NULL,
  assignment uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  created_version bigint NOT NULL,
  title text NOT NULL CHECK (length(trim(title)) > 0),
  depends_on uuid,
  finding uuid,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','working','blocked','disputed','done')),
  note text,
  decision text,
  PRIMARY KEY (tenant,assignment,id),
  UNIQUE (tenant,assignment,created_version),
  FOREIGN KEY (tenant,assignment) REFERENCES assignment_groups ON DELETE CASCADE,
  FOREIGN KEY (tenant,assignment,depends_on) REFERENCES assignment_work ON DELETE CASCADE,
  FOREIGN KEY (tenant,assignment,finding) REFERENCES assignment_findings ON DELETE CASCADE,
  CHECK (depends_on <> id),
  CHECK (state NOT IN ('blocked','disputed') OR note IS NOT NULL)
);

-- One executor per assignment, audience version and work item. Store
-- screened questions and opaque evidence keys, never generated answers.
CREATE TABLE IF NOT EXISTS assignment_runs (
  tenant text NOT NULL,
  assignment uuid NOT NULL,
  revision bigint NOT NULL,
  group_version bigint NOT NULL CHECK(group_version >= 0),
  subject text NOT NULL,
  actor text NOT NULL,
  policy_revision text NOT NULL,
  signature text NOT NULL,
  steps jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(steps) = 'array'),
  calls integer NOT NULL DEFAULT 0 CHECK (calls >= 0),
  attempt uuid,
  lease_until timestamptz,
  PRIMARY KEY (tenant,assignment,revision,group_version,subject,policy_revision),
  FOREIGN KEY (tenant,assignment,revision) REFERENCES assignment_revisions ON DELETE CASCADE,
  CHECK ((attempt IS NULL) = (lease_until IS NULL))
);

-- Preserve the affected libraries across PDF replacements. The assignment-only
-- installation has no document index. Reapplying this migration is safe.
ALTER TABLE assignment_runs ADD COLUMN IF NOT EXISTS evidence_drives text[];
DO $$
BEGIN
  IF to_regprocedure('brain_run_drives(text,jsonb)') IS NOT NULL THEN
    UPDATE assignment_runs SET evidence_drives=brain_run_drives(tenant,steps) WHERE evidence_drives IS NULL;
    ALTER TABLE assignment_runs ALTER COLUMN evidence_drives SET DEFAULT '{}';
  END IF;
END $$;

-- Existing runs remain usable under their original, single-version policy.
-- Only compatible adaptive runs can share a request allowance and evidence.
-- Keep an expiring proposal reservation separate from approval and dispatch.
ALTER TABLE assignment_runs ADD COLUMN IF NOT EXISTS draft_token uuid;
ALTER TABLE assignment_runs ADD COLUMN IF NOT EXISTS draft_until timestamptz;
ALTER TABLE assignment_runs ADD COLUMN IF NOT EXISTS continuity text;
ALTER TABLE assignment_runs ADD COLUMN IF NOT EXISTS basis text;
ALTER TABLE assignment_runs ADD COLUMN IF NOT EXISTS plan_changes jsonb NOT NULL DEFAULT '[]'
  CHECK (jsonb_typeof(plan_changes) = 'array');

-- A coverage receipt contains only a fingerprint, verdicts and offsets
-- into the current requirements and evidence. Reopen sources on each use.
ALTER TABLE assignment_runs ADD COLUMN IF NOT EXISTS objective_check jsonb
  CHECK (jsonb_typeof(objective_check) = 'object');

-- A pending question is scoped to one plan and the current chat.
-- Replies live only in the ordinary assignment revision or group decision.
ALTER TABLE assignment_runs ADD COLUMN IF NOT EXISTS human_input jsonb
  CHECK (jsonb_typeof(human_input) = 'object');

-- An explicit subscription points at a verified run. Only the worker holding
-- the current lease can advance it. No prompts, responses or credentials.
CREATE TABLE IF NOT EXISTS assignment_watches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant text NOT NULL,
  drive text NOT NULL,
  assignment uuid NOT NULL,
  revision bigint NOT NULL,
  group_version bigint NOT NULL,
  subject text NOT NULL,
  policy_revision text NOT NULL,
  actor text NOT NULL,
  conversation text NOT NULL,
  continuity text NOT NULL,
  generations uuid[] NOT NULL CHECK (cardinality(generations)>0),
  files uuid[] NOT NULL CHECK (cardinality(files)>0),
  evidence uuid[] NOT NULL CHECK (cardinality(evidence)=cardinality(files)),
  attempt uuid,
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant,assignment,revision,group_version,subject,policy_revision)
    REFERENCES assignment_runs ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS assignment_watch_target
  ON assignment_watches(tenant,assignment,(group_version>0),subject);
CREATE INDEX IF NOT EXISTS assignment_watch_due ON assignment_watches(tenant,drive,available_at);

-- The original personal chat reviews a specific Outlook action. Its text
-- is separate from research, shared findings and the company index.
CREATE TABLE IF NOT EXISTS assignment_drafts (
  tenant text NOT NULL,
  assignment uuid NOT NULL,
  revision bigint NOT NULL,
  actor text NOT NULL,
  conversation text NOT NULL,
  operation uuid NOT NULL DEFAULT gen_random_uuid(),
  intent text NOT NULL,
  activity text NOT NULL,
  group_version bigint NOT NULL,
  work_item text NOT NULL,
  plan_revision integer NOT NULL CHECK(plan_revision > 0),
  evidence_digest text NOT NULL,
  policy_revision text NOT NULL,
  source_revision text NOT NULL,
  resource text NOT NULL,
  mailbox text NOT NULL,
  content jsonb,
  fingerprint text NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN
    ('pending','approved','rejected','superseded','uncertain','changed','verified')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  decided_by text,
  decided_at timestamptz,
  attempted_at timestamptz,
  message_id text,
  message_version text,
  checked_at timestamptz,
  PRIMARY KEY (tenant,operation),
  UNIQUE (tenant,assignment,activity),
  FOREIGN KEY (tenant,assignment,revision) REFERENCES assignment_revisions ON DELETE CASCADE,
  CHECK ((content IS NOT NULL) = (state IN ('pending','approved'))),
  CHECK (state <> 'verified' OR (message_id IS NOT NULL AND message_version IS NOT NULL AND checked_at IS NOT NULL))
);
-- Existing approvals are always draft-only. Keep the action immutable across retries.
ALTER TABLE assignment_drafts ADD COLUMN IF NOT EXISTS mail_action text NOT NULL
  DEFAULT 'outlook_draft' CHECK (mail_action IN ('outlook_draft','outlook_send'));
-- Keep only the delivery kind, file count and receipt digest after dispatch.
ALTER TABLE assignment_drafts ADD COLUMN IF NOT EXISTS mail_receipt jsonb;
-- The upload phase and immutable draft ID survive a restart. Never store a session URL.
ALTER TABLE assignment_drafts ADD COLUMN IF NOT EXISTS mail_upload jsonb;
-- One outstanding proposal or committed attempt per logical request.
CREATE UNIQUE INDEX IF NOT EXISTS assignment_draft_intent
  ON assignment_drafts(tenant,assignment,intent) WHERE state NOT IN ('rejected','superseded');

-- A coordinated email cannot bypass its prerequisite documents through a standalone handler.
ALTER TABLE assignment_drafts ADD COLUMN IF NOT EXISTS execution_digest text;

-- Each approved document has one durable write claim. Never persist a token,
-- preauthenticated transfer URL or the Word file. Clear the text on decision.
CREATE TABLE IF NOT EXISTS assignment_documents (
  tenant text NOT NULL,
  assignment uuid NOT NULL,
  revision bigint NOT NULL,
  actor text NOT NULL,
  conversation text NOT NULL,
  intent text NOT NULL,
  operation uuid NOT NULL,
  binding text NOT NULL,
  state text NOT NULL CHECK (state IN ('pending','superseded','rejected','uncertain','changed','verified')),
  content jsonb,
  digest text NOT NULL,
  expires_at timestamptz NOT NULL,
  decided_at timestamptz,
  item_id text,
  item_version text,
  checked_at timestamptz,
  PRIMARY KEY (tenant, operation),
  FOREIGN KEY (tenant,assignment,revision) REFERENCES assignment_revisions ON DELETE CASCADE,
  CHECK ((state='pending') = (content IS NOT NULL)),
  CHECK(state<>'verified' OR (item_id IS NOT NULL AND item_version IS NOT NULL AND checked_at IS NOT NULL))
);
-- Older pending previews have an opaque binding but no recoverable destination.
ALTER TABLE assignment_documents ADD COLUMN IF NOT EXISTS drive text;
CREATE UNIQUE INDEX IF NOT EXISTS assignment_document_intent
  ON assignment_documents(tenant,assignment,intent) WHERE state NOT IN ('superseded','rejected');
CREATE UNIQUE INDEX IF NOT EXISTS assignment_document_binding
  ON assignment_documents(tenant,assignment,intent,binding);

-- Opt-in alert monitoring is independent of historical search. No mail text,
-- telephone numbers or access credentials in the delivery ledger.
CREATE TABLE IF NOT EXISTS inbox_monitors (
  tenant text NOT NULL, actor text NOT NULL, mailbox text NOT NULL,
  activation uuid NOT NULL, started_at timestamptz NOT NULL,
  cursor_url text, checked_at timestamptz,
  PRIMARY KEY(tenant,actor,mailbox)
);
CREATE TABLE IF NOT EXISTS inbox_alerts (
  tenant text NOT NULL, actor text NOT NULL, mailbox text NOT NULL,
  message_key text NOT NULL, operation uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  outcome text NOT NULL CHECK (outcome IN ('notification_unknown','review','unknown','accepted','failed','connected','completed','unanswered')),
  provider_id text,
  PRIMARY KEY(tenant,actor,mailbox,message_key), UNIQUE(operation)
);

CREATE TABLE IF NOT EXISTS inbox_call_pilots (
  tenant text NOT NULL, activation uuid NOT NULL, actor text NOT NULL,
  until_at timestamptz NOT NULL, stopped boolean NOT NULL DEFAULT false,
  reserved uuid, PRIMARY KEY (tenant,activation)
);
