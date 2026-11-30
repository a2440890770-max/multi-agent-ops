-- Retain failed steps and finalized review summaries when the same attempt is resumed.
ALTER TABLE "execution_attempts" ADD COLUMN "retry_active_baseline_ms" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "execution_attempts" ADD CONSTRAINT "execution_attempts_retry_baseline_check"
  CHECK ("retry_active_baseline_ms" BETWEEN 0 AND "active_elapsed_ms");
--> statement-breakpoint
ALTER TABLE "execution_steps" DROP CONSTRAINT "execution_steps_cycle_fk";
--> statement-breakpoint
ALTER TABLE "task_review_cycles" DROP CONSTRAINT "task_reviews_cycle_fk", DROP CONSTRAINT "task_reviews_attempt_key";
--> statement-breakpoint
ALTER TABLE "execution_attempts" DROP CONSTRAINT "execution_attempts_cycle_key";
--> statement-breakpoint
DROP INDEX "execution_steps_cycle_round_idx";
--> statement-breakpoint
CREATE UNIQUE INDEX "execution_steps_cycle_round_idx" ON "execution_steps" ("attempt_id","role","revision_round")
  WHERE "review_cycle_id" IS NOT NULL AND "status" NOT IN ('failed','cancelled');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION execution_identity_guard_v14() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.id,NEW.task_id,NEW.attempt_no,NEW.executor_mode,NEW.simulation_scenario,NEW.config_snapshot,NEW.requested_by,NEW.created_at)
    IS DISTINCT FROM ROW(OLD.id,OLD.task_id,OLD.attempt_no,OLD.executor_mode,OLD.simulation_scenario,OLD.config_snapshot,OLD.requested_by,OLD.created_at) THEN
    RAISE EXCEPTION 'execution identity and configuration snapshot are immutable' USING ERRCODE='23514';
  END IF;
  IF ROW(NEW.generation,NEW.retry_active_baseline_ms) IS DISTINCT FROM ROW(OLD.generation,OLD.retry_active_baseline_ms)
    AND (OLD.executor_mode='agent' AND OLD.status IN ('failed','cancelled') AND NEW.status='queued'
      AND NEW.generation>OLD.generation AND NEW.retry_active_baseline_ms=OLD.active_elapsed_ms
      AND EXISTS (SELECT 1 FROM tasks t WHERE t.id=OLD.task_id AND t.lifecycle='open'
        AND t.current_attempt_id=OLD.id AND t.work_generation+1=NEW.generation)
      AND EXISTS (SELECT 1 FROM (SELECT role,status,review_cycle_id,frozen_input,validated_output FROM execution_steps
        WHERE attempt_id=OLD.id ORDER BY ordinal DESC LIMIT 1) s
        WHERE s.role IN ('content','review') AND s.status IN ('failed','cancelled')
          AND s.review_cycle_id=OLD.review_cycle_id AND s.frozen_input IS NOT NULL AND s.validated_output IS NULL)) IS NOT TRUE THEN
    RAISE EXCEPTION 'execution generation can advance only when resuming a failed editorial step' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION review_attempt_guard_v16() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.auto_revision_count <> 0 THEN
      RAISE EXCEPTION 'new attempts start with zero reserved revisions' USING ERRCODE='23514';
    END IF;
  ELSE
    IF OLD.review_cycle_id IS NOT NULL AND NEW.review_cycle_id IS DISTINCT FROM OLD.review_cycle_id THEN
      IF OLD.status NOT IN ('failed','cancelled') OR NEW.status<>'queued'
        OR NEW.review_cycle_id IS NULL OR NEW.generation<=OLD.generation
        OR NOT EXISTS (SELECT 1 FROM task_review_cycles r WHERE r.id=OLD.review_cycle_id
          AND r.attempt_id=OLD.id AND r.data->>'status' IN ('failed','cancelled'))
        OR EXISTS (SELECT 1 FROM task_review_cycles WHERE id=NEW.review_cycle_id) THEN
        RAISE EXCEPTION 'only a resumed attempt can replace a finalized failed review cycle' USING ERRCODE='23514';
      END IF;
    END IF;
    IF OLD.review_cycle_id IS NULL AND NEW.review_cycle_id IS NOT NULL THEN
      PERFORM research_live_attempt_v14(NEW.task_id,NEW.id,true);
    END IF;
    IF NEW.auto_revision_count IS DISTINCT FROM OLD.auto_revision_count THEN
      IF NEW.auto_revision_count <> OLD.auto_revision_count+1 OR NOT EXISTS (
        SELECT 1 FROM execution_steps s WHERE s.attempt_id=NEW.id AND s.role='content'
          AND s.review_cycle_id=NEW.review_cycle_id AND s.revision_round=NEW.auto_revision_count
      ) THEN
        RAISE EXCEPTION 'revision count advances only with a newly reserved content step' USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION review_step_guard_v16() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a execution_attempts%ROWTYPE; c task_contents%ROWTYPE; prev execution_steps%ROWTYPE;
  research execution_steps%ROWTYPE; retry boolean := false;
BEGIN
  IF TG_OP='UPDATE' AND ROW(NEW.review_cycle_id,NEW.content_version_id,NEW.revision_round)
      IS DISTINCT FROM ROW(OLD.review_cycle_id,OLD.content_version_id,OLD.revision_round) THEN
    RAISE EXCEPTION 'cycle, content and round bindings are immutable' USING ERRCODE='23514';
  END IF;
  SELECT * INTO a FROM execution_attempts WHERE id=NEW.attempt_id;
  IF NEW.review_cycle_id IS NULL THEN
    IF a.review_cycle_id IS NOT NULL AND NEW.role IN ('content','review') THEN
      RAISE EXCEPTION 'cycle steps must carry their reserved cycle and round' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.review_cycle_id IS DISTINCT FROM a.review_cycle_id
    OR EXISTS (SELECT 1 FROM task_review_cycles WHERE id=NEW.review_cycle_id) THEN
    RAISE EXCEPTION 'cycle steps require the current unfinalized review cycle' USING ERRCODE='23514';
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.runtime_metadata ? 'resumedFromStepId' THEN
      SELECT * INTO prev FROM execution_steps WHERE id=NEW.parent_step_id AND attempt_id=a.id;
      retry := (a.status='queued' AND NEW.status='queued' AND prev.status IN ('failed','cancelled')
        AND prev.validated_output IS NULL AND prev.role=NEW.role AND prev.ordinal<NEW.ordinal
        AND prev.revision_round=NEW.revision_round
        AND prev.content_version_id IS NOT DISTINCT FROM NEW.content_version_id
        AND NEW.runtime_metadata->>'resumedFromStepId'=prev.id::text
        AND NEW.frozen_input#>>'{execution,stepId}'=NEW.id::text
        AND NEW.frozen_input#>>'{execution,inputSnapshotId}'=NEW.input_snapshot_id::text
        AND (NEW.frozen_input #- '{execution,stepId}' #- '{execution,inputSnapshotId}' #- '{runtimeContext,now}')
          =(prev.frozen_input #- '{execution,stepId}' #- '{execution,inputSnapshotId}' #- '{runtimeContext,now}')) IS TRUE;
      IF NOT retry THEN
        RAISE EXCEPTION 'editorial resume must reuse the failed step input and round' USING ERRCODE='23514';
      END IF;
    END IF;
    PERFORM research_live_attempt_v14(a.task_id,a.id,NOT retry);
    SELECT * INTO a FROM execution_attempts WHERE id=NEW.attempt_id;
    IF NEW.role='content' THEN
      IF EXISTS (SELECT 1 FROM task_contents WHERE origin_attempt_id=a.id AND plan IS NULL) THEN
        RAISE EXCEPTION 'legacy content cannot be mixed with structured cycle versions' USING ERRCODE='23514';
      END IF;
      IF retry THEN
        IF a.auto_revision_count IS DISTINCT FROM NEW.revision_round THEN
          RAISE EXCEPTION 'content retries must reuse the reserved revision' USING ERRCODE='23514';
        END IF;
      ELSIF NEW.revision_round=0 THEN
        IF a.auto_revision_count<>0 THEN
          RAISE EXCEPTION 'initial content precedes revision reservations' USING ERRCODE='23514';
        END IF;
      ELSE
        SELECT * INTO prev FROM execution_steps WHERE attempt_id=a.id AND review_cycle_id=NEW.review_cycle_id
          AND role='review' AND revision_round=NEW.revision_round-1 AND status='completed';
        IF a.auto_revision_count IS DISTINCT FROM NEW.revision_round-1 OR prev.status IS DISTINCT FROM 'completed'
          OR prev.ordinal>=NEW.ordinal OR prev.validated_output->'result'->>'outcome' IS DISTINCT FROM 'changes_required' THEN
          RAISE EXCEPTION 'reserve revisions sequentially after a review requesting changes' USING ERRCODE='23514';
        END IF;
      END IF;
    ELSIF NEW.role='review' THEN
      SELECT * INTO c FROM task_contents WHERE id=NEW.content_version_id;
      SELECT * INTO prev FROM execution_steps WHERE id=c.content_step_id;
      IF c.origin_attempt_id IS DISTINCT FROM a.id OR c.source_kind IS DISTINCT FROM 'agent'
        OR c.revision_round IS DISTINCT FROM NEW.revision_round OR c.plan IS NULL
        OR prev.status IS DISTINCT FROM 'completed' OR prev.ordinal>=NEW.ordinal THEN
        RAISE EXCEPTION 'review must follow the completed content step for this round' USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;
  IF NEW.role='review' THEN
    SELECT * INTO c FROM task_contents WHERE id=NEW.content_version_id;
    SELECT * INTO research FROM execution_steps WHERE attempt_id=a.id AND result_id=c.research_result_id;
    IF NEW.frozen_input IS NULL OR research.role IS DISTINCT FROM 'research' OR research.status IS DISTINCT FROM 'completed'
      OR NEW.frozen_input->'content' IS DISTINCT FROM jsonb_build_object(
        'id',c.id,'version',c.version_no,'revisionRound',c.revision_round,'plan',c.plan)
      OR NEW.frozen_input->'researchResult' IS DISTINCT FROM research.validated_output
      OR (NEW.frozen_input->'selectedProject'=research.validated_output->'selectedProject'
        AND (NEW.frozen_input->'runtimeContext'->>'configVersion')::integer=a.config_version) IS NOT TRUE THEN
      RAISE EXCEPTION 'review input must freeze the registered content and research version' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION review_reserve_round_v16() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.review_cycle_id IS NOT NULL AND NEW.role='content' AND NEW.revision_round>0 THEN
    UPDATE execution_attempts SET auto_revision_count=NEW.revision_round
      WHERE id=NEW.attempt_id AND auto_revision_count<NEW.revision_round;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
DO $$
DECLARE definition text := pg_get_functiondef('public.review_cycle_guard_v16()'::regprocedure);
  old_filter text := 'FOR s IN SELECT * FROM execution_steps WHERE attempt_id=a.id AND review_cycle_id=NEW.id';
BEGIN
  IF position(old_filter IN definition) = 0 THEN
    RAISE EXCEPTION 'expected review history guard not found';
  END IF;
  EXECUTE replace(definition, old_filter, 'FOR s IN SELECT * FROM execution_steps WHERE attempt_id=a.id');
END $$;
