ALTER TABLE "task_contents" DROP CONSTRAINT "task_contents_attempt_key";--> statement-breakpoint
ALTER TABLE "execution_attempts" DROP CONSTRAINT "execution_attempts_counts_check";--> statement-breakpoint
ALTER TABLE "execution_attempts" ADD COLUMN "review_cycle_id" uuid;--> statement-breakpoint
ALTER TABLE "execution_steps" ADD COLUMN "review_cycle_id" uuid;--> statement-breakpoint
ALTER TABLE "execution_steps" ADD COLUMN "content_version_id" uuid;--> statement-breakpoint
ALTER TABLE "execution_steps" ADD COLUMN "revision_round" integer;--> statement-breakpoint
ALTER TABLE "task_contents" ADD COLUMN "plan" jsonb;--> statement-breakpoint
ALTER TABLE "task_contents" ADD COLUMN "plan_hash" text;--> statement-breakpoint
ALTER TABLE "task_contents" ADD COLUMN "selection_id" uuid;--> statement-breakpoint
ALTER TABLE "task_contents" ADD COLUMN "research_result_id" text;--> statement-breakpoint
ALTER TABLE "task_contents" ADD COLUMN "content_step_id" uuid;--> statement-breakpoint
ALTER TABLE "task_contents" ADD COLUMN "revision_round" integer;--> statement-breakpoint
ALTER TABLE "task_review_cycles" ADD COLUMN "attempt_id" uuid;--> statement-breakpoint
ALTER TABLE "task_review_cycles" ADD COLUMN "initial_content_version_id" uuid;--> statement-breakpoint
ALTER TABLE "task_review_cycles" ADD COLUMN "final_step_id" uuid;--> statement-breakpoint
ALTER TABLE "execution_attempts" ADD CONSTRAINT "execution_attempts_cycle_key" UNIQUE("id","review_cycle_id");--> statement-breakpoint
ALTER TABLE "execution_steps" ADD CONSTRAINT "execution_steps_cycle_fk" FOREIGN KEY ("attempt_id","review_cycle_id") REFERENCES "public"."execution_attempts"("id","review_cycle_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_steps" ADD CONSTRAINT "execution_steps_content_fk" FOREIGN KEY ("content_version_id") REFERENCES "public"."task_contents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_contents" ADD CONSTRAINT "task_contents_selection_fk" FOREIGN KEY ("task_id","selection_id") REFERENCES "public"."project_selections"("task_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_contents" ADD CONSTRAINT "task_contents_research_fk" FOREIGN KEY ("origin_attempt_id","research_result_id") REFERENCES "public"."execution_steps"("attempt_id","result_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_contents" ADD CONSTRAINT "task_contents_step_fk" FOREIGN KEY ("origin_attempt_id","content_step_id") REFERENCES "public"."execution_steps"("attempt_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_review_cycles" ADD CONSTRAINT "task_reviews_attempt_fk" FOREIGN KEY ("task_id","attempt_id") REFERENCES "public"."execution_attempts"("task_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_review_cycles" ADD CONSTRAINT "task_reviews_cycle_fk" FOREIGN KEY ("attempt_id","id") REFERENCES "public"."execution_attempts"("id","review_cycle_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_review_cycles" ADD CONSTRAINT "task_reviews_initial_content_fk" FOREIGN KEY ("task_id","initial_content_version_id") REFERENCES "public"."task_contents"("task_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_review_cycles" ADD CONSTRAINT "task_reviews_final_step_fk" FOREIGN KEY ("attempt_id","final_step_id") REFERENCES "public"."execution_steps"("attempt_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "execution_steps_cycle_round_idx" ON "execution_steps" USING btree ("attempt_id","role","revision_round") WHERE "execution_steps"."review_cycle_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "execution_steps_review_result_idx" ON "execution_steps" USING btree ("attempt_id",("validated_output"->>'id')) WHERE "execution_steps"."role" = 'review' AND "execution_steps"."validated_output" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "task_contents_legacy_attempt_idx" ON "task_contents" USING btree ("origin_attempt_id") WHERE "task_contents"."plan" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "task_contents_attempt_round_idx" ON "task_contents" USING btree ("origin_attempt_id","revision_round") WHERE "task_contents"."source_kind" = 'agent' AND "task_contents"."plan" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "execution_attempts" ADD CONSTRAINT "execution_attempts_review_cycle_key" UNIQUE("review_cycle_id");--> statement-breakpoint
ALTER TABLE "task_contents" ADD CONSTRAINT "task_contents_step_key" UNIQUE("content_step_id");--> statement-breakpoint
ALTER TABLE "task_review_cycles" ADD CONSTRAINT "task_reviews_attempt_key" UNIQUE("attempt_id");--> statement-breakpoint
ALTER TABLE "execution_attempts" ADD CONSTRAINT "execution_attempts_cycle_mode_check" CHECK ("execution_attempts"."review_cycle_id" IS NULL OR "execution_attempts"."executor_mode" = 'agent');--> statement-breakpoint
ALTER TABLE "execution_attempts" ADD CONSTRAINT "execution_attempts_counts_check" CHECK ("execution_attempts"."attempt_no" >= 1 AND "execution_attempts"."generation" >= 1 AND "execution_attempts"."config_version" >= 1 AND "execution_attempts"."auto_revision_count" BETWEEN 0 AND 3 AND ("execution_attempts"."auto_revision_count" = 0 OR ("execution_attempts"."executor_mode" = 'agent' AND "execution_attempts"."review_cycle_id" IS NOT NULL)));--> statement-breakpoint
ALTER TABLE "execution_steps" ADD CONSTRAINT "execution_steps_review_binding_check" CHECK ((
      ("execution_steps"."review_cycle_id" IS NULL AND "execution_steps"."content_version_id" IS NULL AND "execution_steps"."revision_round" IS NULL)
      OR ("execution_steps"."review_cycle_id" IS NOT NULL AND "execution_steps"."revision_round" IS NOT NULL AND "execution_steps"."revision_round" BETWEEN 0 AND 3
        AND "execution_steps"."authorization_id" IS NULL AND (("execution_steps"."role" = 'content' AND "execution_steps"."content_version_id" IS NULL)
          OR ("execution_steps"."role" = 'review' AND "execution_steps"."content_version_id" IS NOT NULL)))
    ));--> statement-breakpoint
ALTER TABLE "task_contents" ADD CONSTRAINT "task_contents_plan_check" CHECK (((
      "task_contents"."plan" IS NULL AND "task_contents"."plan_hash" IS NULL AND "task_contents"."selection_id" IS NULL AND "task_contents"."research_result_id" IS NULL
        AND "task_contents"."content_step_id" IS NULL AND "task_contents"."revision_round" IS NULL
    ) OR (
      "task_contents"."plan" IS NOT NULL AND jsonb_typeof("task_contents"."plan") = 'object' AND "task_contents"."plan"->>'schemaVersion' = '1.0'
      AND "task_contents"."plan"->>'body' = "task_contents"."body" AND "task_contents"."plan_hash" IS NOT NULL
      AND "task_contents"."plan_hash" = encode(sha256(convert_to("task_contents"."plan"::text,'UTF8')),'hex')
      AND "task_contents"."origin_attempt_id" IS NOT NULL AND "task_contents"."selection_id" IS NOT NULL AND "task_contents"."research_result_id" IS NOT NULL
      AND (("task_contents"."source_kind" = 'agent' AND "task_contents"."content_step_id" IS NOT NULL AND "task_contents"."revision_round" IS NOT NULL AND "task_contents"."revision_round" BETWEEN 0 AND 3)
        OR ("task_contents"."source_kind" = 'manual' AND "task_contents"."content_step_id" IS NULL AND "task_contents"."revision_round" IS NULL))
    )) IS TRUE);--> statement-breakpoint
ALTER TABLE "task_review_cycles" ADD CONSTRAINT "task_reviews_execution_check" CHECK (((
      "task_review_cycles"."attempt_id" IS NULL AND "task_review_cycles"."initial_content_version_id" IS NULL AND "task_review_cycles"."final_step_id" IS NULL
    ) OR (
      "task_review_cycles"."attempt_id" IS NOT NULL AND "task_review_cycles"."initial_content_version_id" IS NOT NULL AND "task_review_cycles"."final_step_id" IS NOT NULL
      AND "task_review_cycles"."data"->>'attemptId' = "task_review_cycles"."attempt_id"::text AND "task_review_cycles"."data"->>'inputVersionId' = "task_review_cycles"."initial_content_version_id"::text
      AND "task_review_cycles"."data"->>'trigger' = 'initial_generation' AND "task_review_cycles"."data"->>'status' IN ('completed','failed','cancelled')
      AND "task_review_cycles"."data"->>'finishedAt' IS NOT NULL AND jsonb_typeof("task_review_cycles"."data"->'records') = 'array'
    )) IS TRUE);
--> statement-breakpoint
-- Cycle IDs are reserved on attempts. No cycle row is created before finalization.
CREATE FUNCTION review_attempt_guard_v16() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.auto_revision_count <> 0 THEN
      RAISE EXCEPTION 'new attempts start with zero reserved revisions' USING ERRCODE='23514';
    END IF;
  ELSE
    IF OLD.review_cycle_id IS NOT NULL AND NEW.review_cycle_id IS DISTINCT FROM OLD.review_cycle_id THEN
      RAISE EXCEPTION 'reserved review cycle is immutable' USING ERRCODE='23514';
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
CREATE TRIGGER execution_attempts_review BEFORE INSERT OR UPDATE ON execution_attempts
FOR EACH ROW EXECUTE FUNCTION review_attempt_guard_v16();
--> statement-breakpoint
CREATE FUNCTION review_step_guard_v16() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a execution_attempts%ROWTYPE; c task_contents%ROWTYPE; prev execution_steps%ROWTYPE; research execution_steps%ROWTYPE;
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
  IF EXISTS (SELECT 1 FROM task_review_cycles WHERE id=NEW.review_cycle_id) THEN
    RAISE EXCEPTION 'finalized cycles cannot receive further step writes' USING ERRCODE='23514';
  END IF;
  IF TG_OP='INSERT' THEN
    PERFORM research_live_attempt_v14(a.task_id,a.id,true);
    -- The live check locks the attempt; re-read its count after taking the lock.
    SELECT * INTO a FROM execution_attempts WHERE id=NEW.attempt_id;
    IF NEW.role='content' THEN
      IF EXISTS (SELECT 1 FROM task_contents WHERE origin_attempt_id=a.id AND plan IS NULL) THEN
        RAISE EXCEPTION 'legacy content cannot be mixed with structured cycle versions' USING ERRCODE='23514';
      END IF;
      IF NEW.revision_round=0 THEN
        IF a.auto_revision_count<>0 THEN
          RAISE EXCEPTION 'initial content precedes revision reservations' USING ERRCODE='23514';
        END IF;
      ELSE
        SELECT * INTO prev FROM execution_steps WHERE attempt_id=a.id AND review_cycle_id=NEW.review_cycle_id
          AND role='review' AND revision_round=NEW.revision_round-1;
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
CREATE TRIGGER execution_steps_review BEFORE INSERT OR UPDATE ON execution_steps
FOR EACH ROW EXECUTE FUNCTION review_step_guard_v16();
--> statement-breakpoint
CREATE FUNCTION review_reserve_round_v16() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.review_cycle_id IS NOT NULL AND NEW.role='content' AND NEW.revision_round>0 THEN
    UPDATE execution_attempts SET auto_revision_count=NEW.revision_round WHERE id=NEW.attempt_id;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER execution_steps_revision_reservation AFTER INSERT ON execution_steps
FOR EACH ROW EXECUTE FUNCTION review_reserve_round_v16();
--> statement-breakpoint
CREATE FUNCTION content_plan_guard_v16() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s execution_steps%ROWTYPE; r execution_steps%ROWTYPE; previous task_contents%ROWTYPE; project jsonb;
BEGIN
  -- Use the same task/attempt lock order as step reservation and finalization.
  PERFORM 1 FROM tasks WHERE id=NEW.task_id FOR UPDATE;
  IF NEW.origin_attempt_id IS NOT NULL THEN
    PERFORM 1 FROM execution_attempts WHERE id=NEW.origin_attempt_id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM task_contents WHERE origin_attempt_id=NEW.origin_attempt_id
        AND ((plan IS NULL) IS DISTINCT FROM (NEW.plan IS NULL))) THEN
      RAISE EXCEPTION 'legacy and structured content cannot share an attempt' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.plan IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO r FROM execution_steps WHERE attempt_id=NEW.origin_attempt_id AND result_id=NEW.research_result_id;
  SELECT p.project INTO project FROM project_selections p WHERE task_id=NEW.task_id AND id=NEW.selection_id;
  IF r.role IS DISTINCT FROM 'research' OR r.status IS DISTINCT FROM 'completed'
    OR (r.validated_output->'execution'->>'taskId'=NEW.task_id::text AND r.validated_output->'selectedProject'=project
      AND NEW.plan->>'projectName'=project->>'name') IS NOT TRUE THEN
    RAISE EXCEPTION 'content plan must bind the selected project and same-attempt research' USING ERRCODE='23514';
  END IF;
  IF NEW.source_kind='agent' THEN
    PERFORM research_live_attempt_v14(NEW.task_id,NEW.origin_attempt_id,true);
    SELECT * INTO s FROM execution_steps WHERE id=NEW.content_step_id AND attempt_id=NEW.origin_attempt_id;
    IF s.role IS DISTINCT FROM 'content' OR s.review_cycle_id IS NULL OR s.status IS DISTINCT FROM 'completed'
      OR s.revision_round IS DISTINCT FROM NEW.revision_round THEN
      RAISE EXCEPTION 'agent content requires its completed reserved content step' USING ERRCODE='23514';
    END IF;
    IF NEW.revision_round>0 THEN
      SELECT * INTO previous FROM task_contents WHERE origin_attempt_id=NEW.origin_attempt_id
        AND source_kind='agent' AND revision_round=NEW.revision_round-1;
      IF previous.id IS NULL OR NEW.parent_version_id IS DISTINCT FROM previous.id THEN
        RAISE EXCEPTION 'revision content must extend the preceding round version' USING ERRCODE='23514';
      END IF;
    ELSIF NEW.parent_version_id IS NOT NULL THEN
      RAISE EXCEPTION 'initial structured content starts a new attempt version chain' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER task_contents_plan BEFORE INSERT ON task_contents
FOR EACH ROW EXECUTE FUNCTION content_plan_guard_v16();
--> statement-breakpoint
CREATE FUNCTION review_output_guard_v16(s execution_steps, owner_task uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE o jsonb := s.validated_output;
BEGIN
  IF s.review_cycle_id IS NULL OR (o->'execution'=s.frozen_input->'execution'
      AND o->'execution'->>'taskId'=owner_task::text AND o->>'contentResultId'=s.content_version_id::text
      AND o->'selectedProject'=s.frozen_input->'selectedProject'
      AND (o->'metadata'->>'configVersion')::integer=(s.frozen_input->'runtimeContext'->>'configVersion')::integer
      AND length(btrim(o->>'id'))>0 AND o->'result'->>'schemaVersion'='1.0'
      AND o->'result'->>'outcome' IN ('pass','changes_required','manual_required')
      AND jsonb_typeof(o->'result'->'checks')='array' AND jsonb_array_length(o->'result'->'checks')>0
      AND jsonb_typeof(o->'result'->'blockingIssues')='array'
      AND ((o->'result'->>'outcome'='pass')=(jsonb_array_length(o->'result'->'blockingIssues')=0))) IS NOT TRUE THEN
    RAISE EXCEPTION 'review output must match its frozen execution, content, policy and outcome' USING ERRCODE='23514';
  END IF;
END; $$;
--> statement-breakpoint
CREATE FUNCTION research_step_guard_v16() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_task uuid; auth research_authorizations%ROWTYPE; previous_version integer; chosen_project jsonb;
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'execution step history is immutable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' THEN
    IF (OLD.status IN ('completed','failed','cancelled') AND NEW IS DISTINCT FROM OLD)
      OR ROW(NEW.id,NEW.attempt_id,NEW.ordinal,NEW.role,NEW.parent_step_id,NEW.authorization_id)
        IS DISTINCT FROM ROW(OLD.id,OLD.attempt_id,OLD.ordinal,OLD.role,OLD.parent_step_id,OLD.authorization_id)
      OR (OLD.frozen_input IS NOT NULL AND ROW(NEW.input_snapshot_id,NEW.frozen_input)
        IS DISTINCT FROM ROW(OLD.input_snapshot_id,OLD.frozen_input)) THEN
      RAISE EXCEPTION 'step identity, frozen input and terminal history are immutable' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.parent_step_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM execution_steps p
      WHERE p.id=NEW.parent_step_id AND p.attempt_id=NEW.attempt_id AND p.ordinal<NEW.ordinal) THEN
    RAISE EXCEPTION 'parent step must precede the child in the same attempt' USING ERRCODE='23514';
  END IF;
  SELECT task_id INTO owner_task FROM execution_attempts WHERE id=NEW.attempt_id;
  IF NEW.frozen_input IS NOT NULL THEN
    IF NEW.frozen_input->'execution'->>'taskId' IS DISTINCT FROM owner_task::text THEN
      RAISE EXCEPTION 'frozen step input belongs to another task' USING ERRCODE='23514';
    END IF;
    IF TG_OP='INSERT' THEN
      PERFORM research_live_attempt_v14(owner_task,NEW.attempt_id,false);
    ELSIF OLD.frozen_input IS NULL THEN
      PERFORM research_live_attempt_v14(owner_task,NEW.attempt_id,false);
    END IF;
    IF NEW.role='research' THEN
      SELECT * INTO auth FROM research_authorizations WHERE id=NEW.authorization_id AND attempt_id=NEW.attempt_id;
      SELECT project INTO chosen_project FROM project_selections WHERE id=auth.selection_id;
      IF auth.id IS NULL OR (NEW.frozen_input->'authorization'->>'id'=auth.id::text
          AND NEW.frozen_input->'authorization'->>'mode'=auth.mode
          AND NEW.frozen_input->'selectedProject'=chosen_project) IS NOT TRUE THEN
        RAISE EXCEPTION 'research input must match its authorization and selection' USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;
  IF NEW.validated_output IS NOT NULL THEN
    IF TG_OP='INSERT' THEN
      PERFORM research_live_attempt_v14(owner_task,NEW.attempt_id,true);
    ELSIF OLD.validated_output IS NULL THEN
      PERFORM research_live_attempt_v14(owner_task,NEW.attempt_id,true);
    END IF;
    IF NEW.role='supervisor' THEN
      IF (NEW.validated_output->>'decision' IN ('awaiting_selection','needs_clarification','needs_materials','ready_for_content')) IS NOT TRUE THEN
        RAISE EXCEPTION 'invalid supervisor decision discriminator' USING ERRCODE='23514';
      END IF;
    ELSIF NEW.role='research' THEN
      IF auth.id IS NULL OR auth.consumed_by_step_id IS DISTINCT FROM NEW.id OR auth.consumed_at IS NULL
        OR (NEW.validated_output->'execution'->>'taskId'=owner_task::text
          AND NEW.validated_output->'selectedProject'=chosen_project) IS NOT TRUE
        OR NOT EXISTS (SELECT 1 FROM research_registries WHERE authorization_id=auth.id AND step_id=NEW.id) THEN
        RAISE EXCEPTION 'research output requires consumed authorization and registered evidence' USING ERRCODE='23514';
      END IF;
      IF auth.mode='initial' THEN
        IF NEW.result_version IS DISTINCT FROM 1 OR NEW.parent_result_id IS NOT NULL THEN
          RAISE EXCEPTION 'initial research starts a new attempt report chain' USING ERRCODE='23514';
        END IF;
      ELSE
        SELECT result_version INTO previous_version FROM execution_steps
          WHERE attempt_id=NEW.attempt_id AND result_id=auth.base_result_id;
        IF NEW.parent_result_id IS DISTINCT FROM auth.base_result_id
          OR NEW.result_version IS DISTINCT FROM previous_version+1 THEN
          RAISE EXCEPTION 'supplement must extend the authorized report version' USING ERRCODE='23514';
        END IF;
      END IF;
    ELSIF NEW.role='review' THEN
      PERFORM review_output_guard_v16(NEW,owner_task);
    ELSE
      RAISE EXCEPTION 'structured output is not supported for this role' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
DROP TRIGGER execution_steps_research_history ON execution_steps;
--> statement-breakpoint
CREATE TRIGGER execution_steps_research_history BEFORE INSERT OR UPDATE OR DELETE ON execution_steps
FOR EACH ROW EXECUTE FUNCTION research_step_guard_v16();
--> statement-breakpoint
CREATE FUNCTION review_cycle_guard_v16() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a execution_attempts%ROWTYPE; last_step execution_steps%ROWTYPE; initial_content task_contents%ROWTYPE;
  current_content task_contents%ROWTYPE; s execution_steps%ROWTYPE; record jsonb; expected_issues jsonb;
  expected_checks jsonb; expected_scores jsonb; record_index integer := 0;
BEGIN
  IF NEW.attempt_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM execution_attempts WHERE id::text=NEW.data->>'attemptId' AND executor_mode='agent') THEN
      RAISE EXCEPTION 'agent cycles require relational execution bindings' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  PERFORM 1 FROM tasks WHERE id=NEW.task_id FOR UPDATE;
  SELECT * INTO a FROM execution_attempts WHERE id=NEW.attempt_id FOR UPDATE;
  SELECT * INTO initial_content FROM task_contents WHERE origin_attempt_id=a.id AND source_kind='agent' AND revision_round=0;
  SELECT * INTO current_content FROM task_contents WHERE origin_attempt_id=a.id AND source_kind='agent' AND plan IS NOT NULL
    ORDER BY revision_round DESC LIMIT 1;
  SELECT * INTO last_step FROM execution_steps WHERE attempt_id=a.id AND review_cycle_id=NEW.id ORDER BY ordinal DESC LIMIT 1;
  IF a.review_cycle_id IS DISTINCT FROM NEW.id OR a.config_version IS DISTINCT FROM NEW.config_version
    OR initial_content.id IS NULL OR NEW.initial_content_version_id IS DISTINCT FROM initial_content.id
    OR NEW.content_version_id IS DISTINCT FROM current_content.id OR last_step.id IS NULL
    OR NEW.final_step_id IS DISTINCT FROM last_step.id
    OR ((NEW.data->>'finishedAt')::timestamptz=date_trunc('milliseconds',last_step.finished_at)
      AND NEW.data->>'requestedBy'=a.requested_by::text) IS NOT TRUE
    OR EXISTS (SELECT 1 FROM execution_steps WHERE attempt_id=a.id AND review_cycle_id=NEW.id AND status IN ('queued','running')) THEN
    RAISE EXCEPTION 'cycle summary must bind its initial/current content and final terminal step' USING ERRCODE='23514';
  END IF;
  IF NEW.data->>'status'='completed' THEN
    PERFORM research_live_attempt_v14(NEW.task_id,a.id,true);
    IF last_step.role IS DISTINCT FROM 'review' OR last_step.status IS DISTINCT FROM 'completed'
      OR NOT (last_step.validated_output->'result'->>'outcome' IN ('pass','manual_required')
        OR (last_step.validated_output->'result'->>'outcome'='changes_required' AND a.auto_revision_count=3)) THEN
      RAISE EXCEPTION 'completed cycle must reach pass, manual handling or the revision limit' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.data->>'status' IS DISTINCT FROM last_step.status OR last_step.status NOT IN ('failed','cancelled') THEN
    RAISE EXCEPTION 'failed/cancelled cycle must preserve its final step status' USING ERRCODE='23514';
  END IF;
  FOR s IN SELECT * FROM execution_steps WHERE attempt_id=a.id AND review_cycle_id=NEW.id
      AND role='review' AND status='completed' ORDER BY ordinal LOOP
    record := NEW.data->'records'->record_index;
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',i->>'id','kind',i->>'kind','message',i->>'message','resolved',false) ORDER BY n),'[]'::jsonb)
      INTO expected_issues FROM jsonb_array_elements(s.validated_output->'result'->'blockingIssues') WITH ORDINALITY AS x(i,n);
    SELECT coalesce(jsonb_agg(i->>'label' || '：' || (i->>'detail') ORDER BY n),'[]'::jsonb)
      INTO expected_checks FROM jsonb_array_elements(s.validated_output->'result'->'checks') WITH ORDINALITY AS x(i,n);
    SELECT coalesce(jsonb_agg(jsonb_build_object('name',i->>'name','value',i->'value','source','model') ORDER BY n),'[]'::jsonb)
      INTO expected_scores FROM jsonb_array_elements(s.validated_output->'result'->'scores') WITH ORDINALITY AS x(i,n);
    IF (record->>'id'=s.validated_output->>'id' AND record->>'cycleId'=NEW.id::text
        AND record->>'contentVersionId'=s.content_version_id::text
        AND record->>'outcome'=s.validated_output->'result'->>'outcome'
        AND record->'blockingIssues'=expected_issues AND record->'checks'=expected_checks AND record->'scores'=expected_scores
        AND (record->>'createdAt')::timestamptz=date_trunc('milliseconds',s.finished_at)) IS NOT TRUE THEN
      RAISE EXCEPTION 'cycle records must faithfully project completed review steps in order' USING ERRCODE='23514';
    END IF;
    record_index := record_index+1;
  END LOOP;
  IF jsonb_array_length(NEW.data->'records') IS DISTINCT FROM record_index THEN
    RAISE EXCEPTION 'cycle summary cannot omit or invent review records' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER task_reviews_execution BEFORE INSERT ON task_review_cycles
FOR EACH ROW EXECUTE FUNCTION review_cycle_guard_v16();
