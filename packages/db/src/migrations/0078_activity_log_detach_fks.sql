-- M95 option B: keep activity_log strictly append-only (0076 untouched) and let
-- company/agent deletion leave their audit rows in place ("detached").
-- The three FKs from activity_log to companies/agents/heartbeat_runs are what
-- forced the delete paths to remove activity rows; with them gone a deleted
-- company/agent/run simply leaves dangling ids in its historical audit rows.
-- Insert-time integrity is preserved by a BEFORE INSERT trigger raising the
-- same SQLSTATE as an FK (23503) when a new row points at a missing parent.
ALTER TABLE "activity_log" DROP CONSTRAINT IF EXISTS "activity_log_company_id_companies_id_fk";--> statement-breakpoint
ALTER TABLE "activity_log" DROP CONSTRAINT IF EXISTS "activity_log_agent_id_agents_id_fk";--> statement-breakpoint
ALTER TABLE "activity_log" DROP CONSTRAINT IF EXISTS "activity_log_run_id_heartbeat_runs_id_fk";--> statement-breakpoint
CREATE OR REPLACE FUNCTION activity_log_check_refs()
RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM companies WHERE id = NEW.company_id) THEN
    RAISE EXCEPTION 'activity_log.company_id % does not reference an existing company', NEW.company_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW.agent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM agents WHERE id = NEW.agent_id) THEN
    RAISE EXCEPTION 'activity_log.agent_id % does not reference an existing agent', NEW.agent_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW.run_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM heartbeat_runs WHERE id = NEW.run_id) THEN
    RAISE EXCEPTION 'activity_log.run_id % does not reference an existing heartbeat run', NEW.run_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS activity_log_check_refs ON activity_log;--> statement-breakpoint
CREATE TRIGGER activity_log_check_refs
BEFORE INSERT ON activity_log
FOR EACH ROW EXECUTE FUNCTION activity_log_check_refs();
