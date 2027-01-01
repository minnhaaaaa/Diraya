-- Run as this database's migration owner after both schemas and runtime-grants.sql.
-- Supply tenant_id (canonical Entra directory ID) and runtime_role via psql -v.
-- A second tenant or a pre-existing foreign row aborts the entire transaction.
\set ON_ERROR_STOP on
BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('diraya:migrate',0));
CREATE TABLE IF NOT EXISTS diraya_tenant (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  tenant text UNIQUE NOT NULL CHECK (tenant = tenant::uuid::text),
  runtime_role name NOT NULL
);
INSERT INTO diraya_tenant(tenant, runtime_role) VALUES (:'tenant_id', :'runtime_role')
  ON CONFLICT (tenant) DO UPDATE SET runtime_role=excluded.runtime_role;
REVOKE ALL ON diraya_tenant FROM PUBLIC, :"runtime_role";
GRANT SELECT ON diraya_tenant TO :"runtime_role";

-- Files, chunks and relationships already depend on a scoped source generation.
-- Validate existing rows too. Never rewrite or delete data to make a binding fit.
DO $$
DECLARE
  target regclass;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'brain_sources','brain_source_changes','brain_source_reviews',
    'assignments','assignment_revisions','assignment_invitations','assignment_groups',
    'assignment_group_events','assignment_findings','assignment_work','assignment_runs',
    'inbox_call_pilots','inbox_monitors','inbox_alerts','assignment_watches','assignment_drafts','assignment_documents',
    'teams_sign_ins','teams_replies','teams_deliveries','teams_boards','teams_personal_choices'
  ]::regclass[] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conrelid=target AND conname='diraya_directory'
        AND contype='f' AND confrelid='diraya_tenant'::regclass AND convalidated
    ) THEN
      EXECUTE format('ALTER TABLE %s ADD CONSTRAINT diraya_directory
        FOREIGN KEY (tenant) REFERENCES diraya_tenant(tenant)', target);
    END IF;
  END LOOP;
END $$;
COMMIT;
