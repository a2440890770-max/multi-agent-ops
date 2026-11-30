ALTER TABLE "execution_attempts" DROP CONSTRAINT "execution_attempts_status_check";--> statement-breakpoint
ALTER TABLE "execution_attempts" DROP CONSTRAINT "execution_attempts_wait_check";--> statement-breakpoint
ALTER TABLE "tasks" DROP CONSTRAINT "tasks_execution_status_check";--> statement-breakpoint
DROP INDEX "execution_attempts_active_task_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "execution_attempts_active_task_idx" ON "execution_attempts" USING btree ("task_id") WHERE "execution_attempts"."status" IN ('queued', 'running', 'awaiting_clarification', 'awaiting_selection', 'awaiting_materials', 'awaiting_analysis', 'awaiting_content');--> statement-breakpoint
ALTER TABLE "execution_attempts" ADD CONSTRAINT "execution_attempts_status_check" CHECK ("execution_attempts"."status" IN ('queued', 'running', 'awaiting_clarification', 'awaiting_selection', 'awaiting_materials', 'awaiting_analysis', 'awaiting_content', 'ready', 'failed', 'cancelled'));--> statement-breakpoint
ALTER TABLE "execution_attempts" ADD CONSTRAINT "execution_attempts_wait_check" CHECK (("execution_attempts"."status" NOT IN ('awaiting_selection','awaiting_materials','awaiting_analysis','awaiting_content') OR "execution_attempts"."executor_mode" = 'agent') AND ("execution_attempts"."executor_mode" <> 'agent' OR "execution_attempts"."status" NOT IN ('awaiting_clarification','awaiting_selection','awaiting_materials','awaiting_analysis','awaiting_content') OR ("execution_attempts"."executor_id" IS NULL AND "execution_attempts"."active_since" IS NULL AND "execution_attempts"."next_run_at" IS NULL)));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_execution_status_check" CHECK ("tasks"."execution_status" IN ('awaiting_clarification', 'awaiting_selection', 'awaiting_materials', 'awaiting_analysis', 'awaiting_content', 'queued', 'running', 'needs_human', 'ready', 'failed', 'cancelled'));--> statement-breakpoint
DO $migration$
DECLARE definition text;
BEGIN
  definition:=pg_get_functiondef('research_live_attempt_v14(uuid,uuid,boolean)'::regprocedure);
  IF position($old$'awaiting_materials','awaiting_content'$old$ IN definition)=0 THEN
    RAISE EXCEPTION 'unexpected research live guard version';
  END IF;
  EXECUTE replace(definition,$old$'awaiting_materials','awaiting_content'$old$,$new$'awaiting_materials','awaiting_analysis','awaiting_content'$new$);
  definition:=pg_get_functiondef('research_step_guard_v16()'::regprocedure);
  IF position($old$'needs_materials','ready_for_content'$old$ IN definition)=0 THEN
    RAISE EXCEPTION 'unexpected supervisor decision guard version';
  END IF;
  EXECUTE replace(definition,$old$'needs_materials','ready_for_content'$old$,$new$'needs_materials','analysis_failed','ready_for_content'$new$);
END;
$migration$;
--> statement-breakpoint
CREATE FUNCTION research_analysis_checkpoint_guard_v29() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE item jsonb;
BEGIN
  IF OLD.runtime_metadata ? 'analysisChunks' THEN
    FOR item IN SELECT value FROM jsonb_array_elements(OLD.runtime_metadata->'analysisChunks') LOOP
      IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(NEW.runtime_metadata->'analysisChunks','[]'::jsonb)) n
        WHERE n->>'key'=item->>'key' AND n=item) THEN
        RAISE EXCEPTION 'analysis checkpoints are append-only' USING ERRCODE='23514';
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER research_analysis_checkpoint_history BEFORE UPDATE ON execution_steps
FOR EACH ROW EXECUTE FUNCTION research_analysis_checkpoint_guard_v29();
--> statement-breakpoint
-- Reclassify only paused current attempts whose last accepted result is an analysis failure.
-- Keep all immutable decisions, originals and previous failures unchanged. Never queue work.
DO $migration$
DECLARE row record;
BEGIN
  FOR row IN SELECT t.id,t.team_id,t.revision,a.id AS attempt_id FROM tasks t JOIN execution_attempts a ON a.id=t.current_attempt_id
    WHERE t.lifecycle='open' AND t.execution_status='awaiting_materials' AND a.status='awaiting_materials'
      AND a.executor_id IS NULL AND a.cancel_requested_at IS NULL AND t.team_id IS NOT NULL
      AND EXISTS(SELECT 1 FROM LATERAL (SELECT s.validated_output FROM execution_steps s WHERE s.attempt_id=a.id
        AND s.role='research' AND s.status='completed' ORDER BY s.result_version DESC LIMIT 1) latest
        WHERE latest.validated_output->'warnings' @> '[{"code":"ANALYSIS_FAILED"}]'::jsonb)
    FOR UPDATE OF t,a
  LOOP
    UPDATE execution_attempts SET status='awaiting_analysis',current_step='资料已齐，分析失败，等待重试分析' WHERE id=row.attempt_id;
    UPDATE tasks SET execution_status='awaiting_analysis',current_step='资料已齐，分析失败，等待重试分析',revision=row.revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=row.id;
    INSERT INTO audit_events(team_id,task_id,actor_type,action,target_type,target_id,before_revision,after_revision,outcome,reason,request_id)
      VALUES(row.team_id,row.id,'worker','research.analysis_wait_classified','task',row.id,row.revision,row.revision+1,'succeeded','原文已保存；纠正分析失败被归类为缺资料的状态，不自动执行。','migration-0029');
  END LOOP;
END;
$migration$;
