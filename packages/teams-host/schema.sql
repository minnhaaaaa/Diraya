-- Apply after the Company Brain's schema.sql and assignments.sql.
-- One row per accepted Teams message. The primary key stops a redelivered
-- message from being answered twice. No question or answer text is stored.
CREATE TABLE IF NOT EXISTS teams_replies (
  tenant text NOT NULL,
  assignment uuid NOT NULL,
  activity text NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  -- Where to reply after a restart, taken from the verified message.
  service_url text NOT NULL,
  sender text NOT NULL,
  bot text NOT NULL,
  -- pending: not answered yet, safe to try again
  -- sending: handed to Teams, outcome not known yet, never sent again
  -- unconfirmed: the outcome was lost, so the employee may have the reply
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending','sending','delivered','unconfirmed','withheld','failed')),
  -- Also identifies the worker's turn. A slow worker cannot act on a later one.
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts > 0),
  retry_at timestamptz NOT NULL,
  reply text,
  delivered_at timestamptz,
  PRIMARY KEY (tenant, assignment, activity),
  FOREIGN KEY (tenant, assignment) REFERENCES assignments(tenant, id) ON DELETE CASCADE,
  CHECK ((state = 'delivered') = (reply IS NOT NULL)),
  CHECK ((reply IS NULL) = (delivered_at IS NULL))
);
CREATE INDEX IF NOT EXISTS teams_replies_due ON teams_replies (tenant, retry_at)
  WHERE state IN ('pending','sending');

-- A question waiting for the employee's silent Microsoft sign-in. The question
-- is erased when the sign-in finishes or fails. No token is ever stored.
CREATE TABLE IF NOT EXISTS teams_sign_ins (
  -- Internal reference, separate from the identifier issued by Microsoft.
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant text NOT NULL,
  actor text NOT NULL,
  conversation text NOT NULL,
  activity text NOT NULL,
  service_url text NOT NULL,
  sender text NOT NULL,
  bot text NOT NULL,
  locale text NOT NULL CHECK (locale IN ('en','ar')),
  time_zone text,
  event jsonb,
  state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting','exchanging','done','failed')),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  UNIQUE (tenant, actor, conversation, activity),
  CHECK ((event IS NULL) = (state IN ('done','failed')))
);
CREATE INDEX IF NOT EXISTS teams_sign_ins_expiry ON teams_sign_ins (expires_at);
-- Prevent a group sign-in exchange from being replayed in a personal scope.
ALTER TABLE teams_sign_ins ADD COLUMN IF NOT EXISTS group_chat boolean NOT NULL DEFAULT false;
-- Older prompts without an OAuth connection expire normally.
ALTER TABLE teams_sign_ins ADD COLUMN IF NOT EXISTS oauth_connection text;
ALTER TABLE teams_sign_ins ADD COLUMN IF NOT EXISTS exchange_id text;
CREATE UNIQUE INDEX IF NOT EXISTS teams_exchange_id ON teams_sign_ins (tenant,oauth_connection,exchange_id);
-- Interactive callbacks carry a verification code, not the exchange identifier.
CREATE UNIQUE INDEX IF NOT EXISTS teams_one_prompt ON teams_sign_ins (tenant,actor,conversation,group_chat,oauth_connection)
  WHERE state IN ('waiting','exchanging') AND oauth_connection IS NOT NULL;

-- One row per reply to a Teams activity, so that a redelivered activity never
-- posts twice. No reply text is stored.
CREATE TABLE IF NOT EXISTS teams_deliveries (
  tenant text NOT NULL,
  actor text NOT NULL,
  conversation text NOT NULL,
  activity text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('reply','notice')),
  -- sending: handed to Teams. If it stays here the outcome is unknown and it is never sent again.
  -- failed: Teams certainly did not show it, so another attempt is safe.
  state text NOT NULL DEFAULT 'sending' CHECK (state IN ('sending','delivered','failed')),
  message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant, actor, conversation, activity, kind),
  CHECK ((state = 'delivered') = (message_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS teams_deliveries_age ON teams_deliveries (created_at);

-- A missing decision grants nothing. A signed-in employee can submit only
-- the most recent private settings card. No plaintext credentials or personal
-- content belong here. A new revision invalidates previously authorised evidence.
CREATE TABLE IF NOT EXISTS teams_personal_choices (
  tenant text NOT NULL,
  actor text NOT NULL,
  revision uuid,
  decided_at timestamptz,
  enabled text[] NOT NULL DEFAULT '{}',
  prompt uuid,
  conversation text,
  offered text[] NOT NULL DEFAULT '{}',
  prompt_until timestamptz,
  PRIMARY KEY (tenant, actor),
  CHECK (revision IS NOT NULL OR cardinality(enabled)=0),
  CHECK ((revision IS NULL) = (decided_at IS NULL)),
  CHECK ((prompt IS NULL) = (conversation IS NULL)),
  CHECK ((prompt IS NULL) = (prompt_until IS NULL))
);

-- Replace the original allowlists in the same statement on new and existing
-- installations. No saved choices or current prompts gain a new source.
ALTER TABLE teams_personal_choices
  DROP CONSTRAINT IF EXISTS teams_personal_choices_enabled_check,
  DROP CONSTRAINT IF EXISTS teams_personal_choices_offered_check,
  ADD CONSTRAINT teams_personal_choices_enabled_check
    CHECK (enabled <@ ARRAY['teams','teamsChannels','teamsMeetings','outlook','gmail','slack','github']),
  ADD CONSTRAINT teams_personal_choices_offered_check
    CHECK (offered <@ ARRAY['teams','teamsChannels','teamsMeetings','outlook','gmail','slack','github']);

-- One encrypted renewal credential per connected provider. Access tokens
-- issued for a short-lived Microsoft or Google session stay in memory.
ALTER TABLE teams_personal_choices
  ADD COLUMN IF NOT EXISTS connections jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(connections) = 'object');

-- Only a Bot Connector response may supply the message to update. No card
-- contents, tokens or mailbox text survive in this delivery record.
CREATE TABLE IF NOT EXISTS teams_boards (
  tenant text NOT NULL, assignment uuid NOT NULL, conversation text NOT NULL,
  message_id text, version bigint NOT NULL, lease uuid, lease_until timestamptz,
  PRIMARY KEY (tenant,assignment,conversation),
  FOREIGN KEY (tenant,assignment) REFERENCES assignments(tenant,id) ON DELETE CASCADE
);
