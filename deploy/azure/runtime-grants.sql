-- Run under the migration owner after both migrations. Supply the existing
-- restricted login with psql -v runtime_role=... . No role or password is created.
\set ON_ERROR_STOP on
BEGIN;
GRANT SELECT, INSERT ON brain_sources, brain_files, brain_chunks, brain_relationships,
  brain_source_changes, brain_source_reviews, assignments, assignment_revisions,
  assignment_invitations, assignment_groups, assignment_group_events, assignment_findings,
  assignment_work, assignment_runs, assignment_watches, assignment_drafts, assignment_documents TO :"runtime_role";
GRANT UPDATE ON brain_sources, brain_files, brain_chunks, brain_source_reviews,
  assignments, assignment_revisions, assignment_invitations, assignment_groups,
  assignment_group_events, assignment_findings, assignment_work, assignment_runs,
  assignment_watches, assignment_drafts, assignment_documents TO :"runtime_role";
GRANT DELETE ON brain_sources, brain_files, brain_source_reviews, assignments,
  assignment_invitations, assignment_findings, assignment_work, assignment_watches TO :"runtime_role";
GRANT EXECUTE ON FUNCTION brain_record_ids(text), brain_run_drives(text,jsonb) TO :"runtime_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON teams_sign_ins, teams_deliveries, teams_boards TO :"runtime_role";
GRANT SELECT, INSERT, UPDATE ON teams_personal_choices TO :"runtime_role";
GRANT SELECT, INSERT, UPDATE ON inbox_call_pilots, inbox_monitors, inbox_alerts TO :"runtime_role";
COMMIT;
