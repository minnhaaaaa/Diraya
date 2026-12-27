-- Apply after the Company Brain's schema.sql and assignments.sql.
-- One row per accepted Teams message. The primary key stops a redelivered
-- message from being answered twice. No question or answer text is stored.
CREATE TABLE IF NOT EXISTS teams_replies (
  tenant text NOT NULL,
  assignment uuid NOT NULL,
  activity text NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  -- Set only after the Bot Connector accepts the reply.
  reply text,
  delivered_at timestamptz,
  PRIMARY KEY (tenant, assignment, activity),
  FOREIGN KEY (tenant, assignment) REFERENCES assignments(tenant, id) ON DELETE CASCADE,
  CHECK ((reply IS NULL) = (delivered_at IS NULL))
);
