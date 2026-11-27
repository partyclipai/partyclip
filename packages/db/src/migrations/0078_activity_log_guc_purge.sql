-- M95 option A: GUC-gated purge for activity_log.
-- 0076 made activity_log strictly append-only, which also broke the two
-- legitimate hard-delete paths (company deletion, agent deletion). This keeps
-- the 0076 triggers and only replaces their function:
--   * UPDATE is always rejected.
--   * DELETE is rejected unless the current transaction opted in with
--       SELECT set_config('partyclip.activity_log_purge', 'on', true);
--     (equivalent to SET LOCAL). is_local=true scopes the setting to the
--     transaction, so it cannot leak to a pooled connection's next user.
-- TRUNCATE does not fire row-level triggers; it was not blocked by 0076
-- either and is not blocked here.
CREATE OR REPLACE FUNCTION activity_log_block_mutation()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND coalesce(current_setting('partyclip.activity_log_purge', true), '') = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'activity_log is append-only: % is not permitted', TG_OP;
END;
$$ LANGUAGE plpgsql;
