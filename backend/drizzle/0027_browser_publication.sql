CREATE TABLE "browser_publication_jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"operation_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"confirmation_id" uuid NOT NULL,
	"state" text NOT NULL,
	"phase" text NOT NULL,
	"message" text NOT NULL,
	"lease_token" uuid,
	"lease_expires_at" timestamp with time zone,
	"submit_intent_at" timestamp with time zone,
	"cancel_requested" boolean DEFAULT false NOT NULL,
	"submission_may_have_occurred" boolean DEFAULT false NOT NULL,
	"platform_post_id" text,
	"url" text,
	"next_check_at" timestamp with time zone,
	"verification_deadline_at" timestamp with time zone,
	"observations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "browser_publication_state_check" CHECK ("browser_publication_jobs"."state" IN ('queued','running','awaiting_user','submitting','processing','published','failed','verification_required','cancelled'))
);
--> statement-breakpoint
CREATE TABLE "publication_asset_sets" (
	"content_version_id" uuid PRIMARY KEY NOT NULL,
	"task_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"asset_ids" jsonb NOT NULL,
	CONSTRAINT "publication_asset_set_revision_check" CHECK ("publication_asset_sets"."revision">0)
);
--> statement-breakpoint
CREATE TABLE "publication_assets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"team_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"content_version_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"metadata" jsonb NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "publication_assets_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "publication_assets_scope_key" UNIQUE("task_id","content_version_id","id")
);
--> statement-breakpoint
CREATE TABLE "publication_previews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"team_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"content_version_id" uuid NOT NULL,
	"approval_id" uuid NOT NULL,
	"asset_revision" integer NOT NULL,
	"payload_hash" text NOT NULL,
	"payload" jsonb NOT NULL,
	"confirmed_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
ALTER TABLE "task_publication_dispatches" DROP CONSTRAINT "publication_dispatches_channel_check";--> statement-breakpoint
ALTER TABLE "browser_publication_jobs" ADD CONSTRAINT "browser_publication_jobs_id_task_publication_dispatches_id_fk" FOREIGN KEY ("id") REFERENCES "public"."task_publication_dispatches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "browser_publication_jobs" ADD CONSTRAINT "browser_publication_jobs_operation_id_task_publication_operations_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."task_publication_operations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "browser_publication_jobs" ADD CONSTRAINT "browser_publication_jobs_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "browser_publication_jobs" ADD CONSTRAINT "browser_publication_jobs_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "browser_publication_jobs" ADD CONSTRAINT "browser_publication_jobs_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "browser_publication_jobs" ADD CONSTRAINT "browser_publication_jobs_confirmation_id_publication_previews_id_fk" FOREIGN KEY ("confirmation_id") REFERENCES "public"."publication_previews"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_asset_sets" ADD CONSTRAINT "publication_asset_sets_content_version_id_task_contents_id_fk" FOREIGN KEY ("content_version_id") REFERENCES "public"."task_contents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_asset_sets" ADD CONSTRAINT "publication_asset_sets_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_assets" ADD CONSTRAINT "publication_assets_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_assets" ADD CONSTRAINT "publication_assets_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_assets" ADD CONSTRAINT "publication_assets_created_by_members_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_assets" ADD CONSTRAINT "publication_assets_task_id_content_version_id_task_contents_task_id_id_fk" FOREIGN KEY ("task_id","content_version_id") REFERENCES "public"."task_contents"("task_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_previews" ADD CONSTRAINT "publication_previews_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_previews" ADD CONSTRAINT "publication_previews_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_previews" ADD CONSTRAINT "publication_previews_content_version_id_task_contents_id_fk" FOREIGN KEY ("content_version_id") REFERENCES "public"."task_contents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_previews" ADD CONSTRAINT "publication_previews_approval_id_task_version_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."task_version_approvals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publication_previews" ADD CONSTRAINT "publication_previews_confirmed_by_members_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "browser_publication_due_idx" ON "browser_publication_jobs" USING btree ("state","next_check_at");--> statement-breakpoint
CREATE UNIQUE INDEX "browser_publication_active_account_idx" ON "browser_publication_jobs" USING btree ("account_id") WHERE "browser_publication_jobs"."state" IN ('queued','running','awaiting_user','submitting','processing','verification_required');--> statement-breakpoint
ALTER TABLE "task_publication_dispatches" ADD CONSTRAINT "publication_dispatches_channel_check" CHECK ("task_publication_dispatches"."channel" IN ('manual','official_api','simulation','browser'));--> statement-breakpoint
CREATE FUNCTION browser_publication_history_v27() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'publication originals and confirmations are immutable' USING ERRCODE='23514';
END; $$;
--> statement-breakpoint
CREATE TRIGGER publication_assets_immutable BEFORE UPDATE OR DELETE ON publication_assets FOR EACH ROW EXECUTE FUNCTION browser_publication_history_v27();
--> statement-breakpoint
CREATE TRIGGER publication_previews_immutable BEFORE UPDATE OR DELETE ON publication_previews FOR EACH ROW EXECUTE FUNCTION browser_publication_history_v27();
--> statement-breakpoint
CREATE FUNCTION browser_publication_scope_v27() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t tasks%ROWTYPE; c task_contents%ROWTYPE; a task_version_approvals%ROWTYPE; p publication_previews%ROWTYPE;
BEGIN
  SELECT * INTO t FROM tasks WHERE id=NEW.task_id;
  IF TG_TABLE_NAME='publication_assets' THEN
    IF NEW.team_id IS DISTINCT FROM t.team_id OR NEW.metadata->>'id' IS DISTINCT FROM NEW.id::text
      OR (NEW.metadata->>'sha256' ~ '^[a-f0-9]{64}$' AND (NEW.metadata->>'bytes')::bigint BETWEEN 1 AND 20971520
      AND (NEW.metadata->>'width')::bigint*(NEW.metadata->>'height')::bigint BETWEEN 1 AND 40000000) IS NOT TRUE THEN
      RAISE EXCEPTION 'invalid publication asset scope' USING ERRCODE='23514'; END IF;
  ELSIF TG_TABLE_NAME='publication_previews' THEN
    SELECT * INTO c FROM task_contents WHERE id=NEW.content_version_id AND task_id=t.id;
    SELECT * INTO a FROM task_version_approvals WHERE id=NEW.approval_id AND task_id=t.id;
    IF NEW.team_id IS DISTINCT FROM t.team_id OR c.id IS NULL OR a.id IS NULL
      OR NEW.content_version_id IS DISTINCT FROM t.current_content_version_id OR NEW.approval_id IS DISTINCT FROM t.current_approval_id
      OR (a.data->>'status'='approved' AND a.content_version_id=c.id AND NEW.payload->>'contentVersionId'=c.id::text
        AND NEW.payload->>'planHash'=c.plan_hash AND NEW.payload->>'title'=c.plan->>'title' AND NEW.payload->>'body'=c.body
        AND NEW.payload->>'taskId'=t.id::text AND NEW.payload->>'accountId'=t.account_id::text
        AND NEW.payload->>'approvalId'=a.id::text AND NEW.payload_hash ~ '^[a-f0-9]{64}$'
        AND jsonb_array_length(NEW.payload->'assets') BETWEEN 1 AND 30) IS NOT TRUE THEN
      RAISE EXCEPTION 'invalid publication preview scope' USING ERRCODE='23514'; END IF;
  ELSE
    SELECT * INTO p FROM publication_previews WHERE id=NEW.confirmation_id;
    IF NEW.team_id IS DISTINCT FROM t.team_id OR NEW.task_id IS DISTINCT FROM p.task_id OR NEW.account_id IS DISTINCT FROM (p.payload->>'accountId')::uuid
      OR NOT EXISTS(SELECT 1 FROM task_publication_dispatches d JOIN task_publication_operations o ON o.id=d.operation_id
        WHERE d.id=NEW.id AND d.operation_id=NEW.operation_id AND d.channel='browser' AND o.task_id=NEW.task_id AND o.account_id=NEW.account_id
          AND o.content_version_id=p.content_version_id AND o.approval_id=p.approval_id) THEN
      RAISE EXCEPTION 'invalid browser publication job scope' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER publication_assets_scope BEFORE INSERT ON publication_assets FOR EACH ROW EXECUTE FUNCTION browser_publication_scope_v27();
--> statement-breakpoint
CREATE TRIGGER publication_previews_scope BEFORE INSERT ON publication_previews FOR EACH ROW EXECUTE FUNCTION browser_publication_scope_v27();
--> statement-breakpoint
CREATE TRIGGER browser_publication_scope BEFORE INSERT ON browser_publication_jobs FOR EACH ROW EXECUTE FUNCTION browser_publication_scope_v27();
--> statement-breakpoint
CREATE FUNCTION browser_publication_job_guard_v27() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE i integer;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'publication history is immutable' USING ERRCODE='23514'; END IF;
  IF ROW(NEW.id,NEW.operation_id,NEW.task_id,NEW.team_id,NEW.account_id,NEW.confirmation_id,NEW.created_at)
      IS DISTINCT FROM ROW(OLD.id,OLD.operation_id,OLD.task_id,OLD.team_id,OLD.account_id,OLD.confirmation_id,OLD.created_at)
    OR (OLD.submit_intent_at IS NOT NULL AND NEW.submit_intent_at IS DISTINCT FROM OLD.submit_intent_at)
    OR (OLD.submission_may_have_occurred AND NOT NEW.submission_may_have_occurred)
    OR (OLD.state IN ('published','failed','cancelled') AND NEW IS DISTINCT FROM OLD)
    OR (NEW.submit_intent_at IS NOT NULL AND NEW.state IN ('queued','running')) THEN
    RAISE EXCEPTION 'browser publication history or submission marker is immutable' USING ERRCODE='23514'; END IF;
  IF jsonb_array_length(NEW.observations)<jsonb_array_length(OLD.observations) THEN RAISE EXCEPTION 'observations are append-only' USING ERRCODE='23514'; END IF;
  IF jsonb_array_length(OLD.observations)>0 THEN
    FOR i IN 0..jsonb_array_length(OLD.observations)-1 LOOP
      IF NEW.observations->i IS DISTINCT FROM OLD.observations->i THEN RAISE EXCEPTION 'observations are append-only' USING ERRCODE='23514'; END IF;
    END LOOP;
  END IF;
  IF OLD.submit_intent_at IS NULL AND NEW.submit_intent_at IS NOT NULL THEN
    IF NEW.state<>'submitting' OR OLD.state<>'running' OR OLD.submission_may_have_occurred OR NEW.cancel_requested
      OR NEW.lease_token IS NULL OR NEW.lease_expires_at<=CURRENT_TIMESTAMP
      OR NOT EXISTS(SELECT 1 FROM tasks t JOIN publication_previews p ON p.id=NEW.confirmation_id
        JOIN task_version_approvals a ON a.id=p.approval_id
        WHERE t.id=NEW.task_id AND t.active_publish_operation_id=NEW.operation_id AND t.current_approval_id=a.id
          AND t.current_content_version_id=p.content_version_id AND t.lifecycle='open' AND a.data->>'status'='approved') THEN
      RAISE EXCEPTION 'browser submit gate rejected' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER browser_publication_history BEFORE UPDATE OR DELETE ON browser_publication_jobs FOR EACH ROW EXECUTE FUNCTION browser_publication_job_guard_v27();
--> statement-breakpoint
CREATE FUNCTION publication_asset_set_guard_v27() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE item text;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'asset set history cannot be deleted' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM tasks WHERE id=NEW.task_id AND active_publish_operation_id IS NOT NULL)
    OR (TG_OP='UPDATE' AND (NEW.task_id<>OLD.task_id OR NEW.content_version_id<>OLD.content_version_id OR NEW.revision<>OLD.revision+1))
    OR jsonb_array_length(NEW.asset_ids)>30
    OR NOT EXISTS(SELECT 1 FROM task_contents WHERE id=NEW.content_version_id AND task_id=NEW.task_id) THEN
    RAISE EXCEPTION 'asset set is frozen or invalid' USING ERRCODE='23514'; END IF;
  FOR item IN SELECT jsonb_array_elements_text(NEW.asset_ids) LOOP
    IF NOT EXISTS(SELECT 1 FROM publication_assets WHERE id::text=item AND task_id=NEW.task_id AND content_version_id=NEW.content_version_id) THEN
      RAISE EXCEPTION 'asset belongs to another task or version' USING ERRCODE='23514'; END IF;
  END LOOP;
  IF (SELECT count(*) FROM jsonb_array_elements_text(NEW.asset_ids))<>(SELECT count(DISTINCT value) FROM jsonb_array_elements_text(NEW.asset_ids)) THEN
    RAISE EXCEPTION 'asset ids must be unique' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER publication_asset_set_history BEFORE INSERT OR UPDATE OR DELETE ON publication_asset_sets FOR EACH ROW EXECUTE FUNCTION publication_asset_set_guard_v27();
