CREATE OR REPLACE FUNCTION research_step_guard_v16() RETURNS trigger LANGUAGE plpgsql AS $$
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
    ELSIF NEW.role='content' THEN
      IF NEW.review_cycle_id IS NULL OR NEW.revision_round IS NULL
        OR (NEW.validated_output->'execution'=NEW.frozen_input->'execution'
          AND NEW.validated_output->'selectedProject'=NEW.frozen_input->'selectedProject'
          AND NEW.validated_output->>'researchResultId'=NEW.frozen_input->'researchResult'->>'id'
          AND (NEW.validated_output->>'revisionRound')::integer=NEW.revision_round
          AND (NEW.validated_output->'metadata'->>'configVersion')::integer=(NEW.frozen_input->'runtimeContext'->>'configVersion')::integer
          AND NEW.validated_output->'result'->>'outcome'='generated'
          AND jsonb_array_length(NEW.validated_output->'metadata'->'skills')>0
          AND NEW.validated_output->>'id'=NEW.runtime_metadata->>'editorialResultId') IS NOT TRUE
        OR NOT EXISTS (SELECT 1 FROM execution_steps r WHERE r.attempt_id=NEW.attempt_id AND r.role='research'
          AND r.status='completed' AND r.validated_output=NEW.frozen_input->'researchResult') THEN
        RAISE EXCEPTION 'content output must bind frozen input, research, round and loaded skills' USING ERRCODE='23514';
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
CREATE FUNCTION content_result_plan_guard_v25() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.plan IS NOT NULL AND NEW.source_kind='agent' AND EXISTS (SELECT 1 FROM execution_steps s WHERE s.id=NEW.content_step_id AND s.runtime_metadata ? 'editorialResultId') AND NOT EXISTS (
    SELECT 1 FROM execution_steps s WHERE s.id=NEW.content_step_id AND s.attempt_id=NEW.origin_attempt_id
      AND s.validated_output->>'id'=NEW.id::text AND s.validated_output->'result'->'plan'=NEW.plan
      AND (s.validated_output->>'parentContentId') IS NOT DISTINCT FROM NEW.parent_version_id::text
  ) THEN
    RAISE EXCEPTION 'adopted plan must equal the validated content result' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER task_contents_validated_plan BEFORE INSERT ON task_contents
FOR EACH ROW EXECUTE FUNCTION content_result_plan_guard_v25();
