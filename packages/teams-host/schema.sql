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
