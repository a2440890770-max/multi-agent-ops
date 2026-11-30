CREATE TABLE "memory_reexecution_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"status" text DEFAULT 'pending_runtime' NOT NULL,
	"restart_role" text NOT NULL,
	"memory_refs" jsonb NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_reexecution_attempt_key" UNIQUE("attempt_id"),
	CONSTRAINT "memory_reexecution_status_check" CHECK ("memory_reexecution_requests"."status" = 'pending_runtime'),
	CONSTRAINT "memory_reexecution_role_check" CHECK ("memory_reexecution_requests"."restart_role" IN ('content','review')),
	CONSTRAINT "memory_reexecution_refs_check" CHECK (jsonb_typeof("memory_reexecution_requests"."memory_refs") = 'array')
);
--> statement-breakpoint
ALTER TABLE "memory_context_refs" DROP CONSTRAINT "memory_context_refs_pk";--> statement-breakpoint
ALTER TABLE "execution_steps" ADD COLUMN "used_memory_refs" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "execution_steps" ADD COLUMN "memory_invalidated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "memory_context_refs" ADD COLUMN "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "memory_context_refs" ADD COLUMN "call_id" uuid;--> statement-breakpoint
ALTER TABLE "memory_context_refs" ADD COLUMN "delivery_id" uuid;--> statement-breakpoint
ALTER TABLE "task_contents" ADD COLUMN "used_memory_refs" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "task_contents" ADD COLUMN "memory_invalidated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "memory_reexecution_requests" ADD CONSTRAINT "memory_reexecution_attempt_fk" FOREIGN KEY ("task_id","attempt_id") REFERENCES "public"."execution_attempts"("task_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_execution_calls" ADD CONSTRAINT "execution_calls_step_id_key" UNIQUE("attempt_id","step_id","id");--> statement-breakpoint
ALTER TABLE "memory_context_refs" ADD CONSTRAINT "memory_context_refs_call_fk" FOREIGN KEY ("attempt_id","step_id","call_id") REFERENCES "public"."task_execution_calls"("attempt_id","step_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_context_refs" ADD CONSTRAINT "memory_context_refs_pk" UNIQUE("step_id","input_snapshot_id","memory_id","memory_version","disposition","delivery_id");
--> statement-breakpoint
-- Keep content immutable; only a first revocation marker may be appended.
CREATE FUNCTION task_content_memory_mark_v24() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND NEW.memory_invalidated_at IS NOT NULL
    AND (OLD.memory_invalidated_at IS NULL OR NEW.memory_invalidated_at=OLD.memory_invalidated_at)
    AND (to_jsonb(NEW)-'memory_invalidated_at')=(to_jsonb(OLD)-'memory_invalidated_at') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'content history is immutable; only a revocation marker may be appended' USING ERRCODE='23514';
END; $$;
--> statement-breakpoint
DROP TRIGGER task_contents_immutable ON task_contents;
--> statement-breakpoint
CREATE TRIGGER task_contents_immutable BEFORE UPDATE OR DELETE ON task_contents
FOR EACH ROW EXECUTE FUNCTION task_content_memory_mark_v24();
--> statement-breakpoint
-- Bind dependencies from the trusted delivery ledger, even if an executor omits them.
-- Insertion and final delivery share the revocation/approval team's serialization lock.
CREATE FUNCTION task_content_memory_input_v24() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_team uuid; owner_account uuid; inherited jsonb := '[]'::jsonb; provided jsonb := '[]'::jsonb;
BEGIN
  SELECT team_id INTO owner_team FROM tasks WHERE id=NEW.task_id;
  PERFORM pg_advisory_xact_lock(hashtextextended('editorial:' || owner_team::text,0));
  SELECT account_id INTO owner_account FROM tasks WHERE id=NEW.task_id;
  IF jsonb_typeof(NEW.used_memory_refs) IS DISTINCT FROM 'array' OR NEW.memory_invalidated_at IS NOT NULL THEN
    RAISE EXCEPTION 'content must start with valid dependency metadata' USING ERRCODE='23514';
  END IF;
  IF NEW.parent_version_id IS NOT NULL THEN
    SELECT used_memory_refs INTO inherited FROM task_contents
      WHERE task_id=NEW.task_id AND id=NEW.parent_version_id AND memory_invalidated_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'invalidated parent content cannot be reused' USING ERRCODE='23514'; END IF;
  END IF;
  IF NEW.origin_attempt_id IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM memory_reexecution_requests WHERE attempt_id=NEW.origin_attempt_id)
      OR EXISTS (SELECT 1 FROM memory_context_refs WHERE attempt_id=NEW.origin_attempt_id AND disposition='invalidated') THEN
      RAISE EXCEPTION 'revoked execution output cannot be adopted' USING ERRCODE='23514';
    END IF;
    SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('id',memory_id::text,'version',memory_version)),'[]'::jsonb)
      INTO provided FROM memory_context_refs WHERE attempt_id=NEW.origin_attempt_id AND disposition='provided';
  END IF;
  SELECT coalesce(jsonb_agg(DISTINCT item),'[]'::jsonb) INTO NEW.used_memory_refs
    FROM jsonb_array_elements(NEW.used_memory_refs || coalesce(inherited,'[]'::jsonb) || provided) item;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(NEW.used_memory_refs) ref
    WHERE NOT EXISTS (SELECT 1 FROM memory_records m WHERE m.id::text=ref->>'id'
      AND m.team_id=owner_team AND m.account_id=owner_account AND m.type='confirmed_experience'
      AND m.status='active' AND m.current_version=(ref->>'version')::integer AND m.confirmed_version=m.current_version)
  ) THEN RAISE EXCEPTION 'content references unavailable memory' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER task_contents_memory BEFORE INSERT ON task_contents
FOR EACH ROW EXECUTE FUNCTION task_content_memory_input_v24();
--> statement-breakpoint
CREATE FUNCTION approval_memory_input_v24() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_team uuid; current_attempt uuid;
BEGIN
  SELECT team_id INTO owner_team FROM tasks WHERE id=NEW.task_id;
  PERFORM pg_advisory_xact_lock(hashtextextended('editorial:' || owner_team::text,0));
  SELECT current_attempt_id INTO current_attempt FROM tasks WHERE id=NEW.task_id;
  IF EXISTS (SELECT 1 FROM memory_reexecution_requests WHERE attempt_id=current_attempt)
    OR EXISTS (SELECT 1 FROM task_contents WHERE id=NEW.content_version_id AND memory_invalidated_at IS NOT NULL) THEN
    RAISE EXCEPTION 'revoked output cannot receive new approval' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER task_approvals_memory BEFORE INSERT ON task_version_approvals
FOR EACH ROW EXECUTE FUNCTION approval_memory_input_v24();
