-- No data rewriting: new Content steps use input 2.0. Old tasks are not resumed.
CREATE FUNCTION content_research_matches_v30(input jsonb, attempt uuid) RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
DECLARE h jsonb:=input->'contentHandoff'; report jsonb; item jsonb; ref jsonb; expected_gaps jsonb;
BEGIN
  IF input->>'schemaVersion' IS DISTINCT FROM '2.0'
    OR input ? 'researchResult' OR input->'revision'->'reviewContext' ? 'researchResult'
    OR h->>'schemaVersion' IS DISTINCT FROM '1.0'
    OR h ?| ARRAY['materials','toolAttempts','repositoryAnalysis','technicalAnalysis','readingBudget']
    OR jsonb_typeof(h->'claims') IS DISTINCT FROM 'array'
    OR jsonb_typeof(h->'evidence') IS DISTINCT FROM 'array'
    OR jsonb_typeof(h->'sources') IS DISTINCT FROM 'array'
    OR jsonb_typeof(h->'gaps') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  SELECT r.validated_output INTO report FROM execution_steps r
    WHERE r.attempt_id=attempt AND r.role='research' AND r.status='completed'
      AND r.result_id::text=h->>'researchResultId';
  IF report IS NULL OR (h->'researchExecution'=report->'execution'
    AND h->'selectedProject'=report->'selectedProject'
    AND input->'selectedProject'=report->'selectedProject'
    AND input->'execution'->>'attemptId'=attempt::text
    AND input->'execution'->>'taskId'=report->'execution'->>'taskId') IS NOT TRUE THEN RETURN false; END IF;
  IF report->'extraction'->'repositoryAnalysis'->'snapshot' ? 'projectMetadata' THEN
    IF h->'projectMetadata' IS DISTINCT FROM report->'extraction'->'repositoryAnalysis'->'snapshot'->'projectMetadata' THEN RETURN false; END IF;
  ELSIF (h->'projectMetadata'->'stars'='null'::jsonb AND h->'projectMetadata'->'primaryLanguage'='null'::jsonb) IS NOT TRUE THEN
    RETURN false;
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(h->'claims') LOOP
    IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(report->'extraction'->'claims') c WHERE c-'questionIds'=item) THEN RETURN false; END IF;
    FOR ref IN SELECT value FROM jsonb_array_elements((item->'evidenceIds') || (item->'refutingEvidenceIds')) LOOP
      IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(h->'evidence') e WHERE e->'id'=ref) THEN RETURN false; END IF;
    END LOOP;
    FOR ref IN SELECT value FROM jsonb_array_elements(item->'premiseClaimIds') LOOP
      IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(h->'claims') c WHERE c->'id'=ref) THEN RETURN false; END IF;
    END LOOP;
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(h->'evidence') LOOP
    IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(report->'extraction'->'evidence') e WHERE e=item)
      OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(h->'sources') s WHERE s->'id'=item->'sourceId') THEN RETURN false; END IF;
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(h->'sources') LOOP
    IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(report->'sources') s WHERE s=item) THEN RETURN false; END IF;
  END LOOP;
  FOR ref IN SELECT value FROM jsonb_array_elements(input->'contentBrief'->'usableClaimIds') LOOP
    IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(h->'claims') c WHERE c->'id'=ref) THEN RETURN false; END IF;
  END LOOP;
  SELECT coalesce(jsonb_agg(value-'questionIds'-'sectionIds'),'[]'::jsonb) INTO expected_gaps
    FROM jsonb_array_elements(report->'extraction'->'gaps');
  IF h->'gaps' IS DISTINCT FROM expected_gaps THEN RETURN false; END IF;
  RETURN true;
END; $$;
--> statement-breakpoint
-- Content receives a grounded writing handoff; complete research remains in its own stored step.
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
    ELSIF NEW.role='content' AND NOT content_research_matches_v30(NEW.frozen_input,NEW.attempt_id) THEN
      RAISE EXCEPTION 'content input must be a grounded compact handoff' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.validated_output IS NOT NULL THEN
    IF TG_OP='INSERT' THEN
      PERFORM research_live_attempt_v14(owner_task,NEW.attempt_id,true);
    ELSIF OLD.validated_output IS NULL THEN
      PERFORM research_live_attempt_v14(owner_task,NEW.attempt_id,true);
    END IF;
    IF NEW.role='supervisor' THEN
      IF (NEW.validated_output->>'decision' IN ('awaiting_selection','needs_clarification','needs_materials','analysis_failed','ready_for_content','ready_for_extraction')) IS NOT TRUE THEN
        RAISE EXCEPTION 'invalid supervisor decision discriminator' USING ERRCODE='23514';
      END IF;
    ELSIF NEW.role='research' THEN
      IF NEW.validated_output ? 'report' OR NEW.validated_output->>'schemaVersion' IS DISTINCT FROM '2.0' OR jsonb_typeof(NEW.validated_output->'materials') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'research returns original materials only' USING ERRCODE='23514';
      END IF;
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
          AND NEW.frozen_input->>'schemaVersion'='2.0'
          AND NEW.validated_output->>'researchResultId'=NEW.frozen_input->'contentHandoff'->>'researchResultId'
          AND (NEW.validated_output->>'revisionRound')::integer=NEW.revision_round
          AND (NEW.validated_output->'metadata'->>'configVersion')::integer=(NEW.frozen_input->'runtimeContext'->>'configVersion')::integer
          AND NEW.validated_output->'result'->>'outcome'='generated'
          AND jsonb_array_length(NEW.validated_output->'metadata'->'skills')>0
          AND NEW.validated_output->>'id'=NEW.runtime_metadata->>'editorialResultId') IS NOT TRUE
        OR NOT content_research_matches_v30(NEW.frozen_input,NEW.attempt_id) THEN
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

