ALTER TABLE "accounts" ADD CONSTRAINT "accounts_team_account_id_key" UNIQUE("team_id","id");--> statement-breakpoint
CREATE TABLE "memory_context_refs" (
	"step_id" uuid NOT NULL,
	"input_snapshot_id" uuid NOT NULL,
	"memory_id" uuid NOT NULL,
	"memory_version" integer NOT NULL,
	"role" text NOT NULL,
	"purpose" text NOT NULL,
	"disposition" text NOT NULL,
	"reason" text,
	"policy_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "memory_context_refs_pk" UNIQUE("step_id","input_snapshot_id","memory_id","memory_version","disposition"),
	CONSTRAINT "memory_context_refs_role_check" CHECK ("memory_context_refs"."role" IN ('supervisor','research','content','review')),
	CONSTRAINT "memory_context_refs_purpose_check" CHECK ("memory_context_refs"."purpose" IN ('creation','reflection','experiment')),
	CONSTRAINT "memory_context_refs_disposition_check" CHECK ("memory_context_refs"."disposition" IN ('provided','trimmed','invalidated')),
	CONSTRAINT "memory_context_refs_policy_check" CHECK ("memory_context_refs"."policy_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "memory_index_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"memory_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"collection" text NOT NULL,
	"provider_id" text NOT NULL,
	"job_id" uuid NOT NULL,
	"content_hash" text NOT NULL,
	"lifecycle" text NOT NULL,
	"cleanup_error" jsonb,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "memory_index_entries_provider_key" UNIQUE("collection","provider_id"),
	CONSTRAINT "memory_index_entries_version_check" CHECK ("memory_index_entries"."version" >= 1),
	CONSTRAINT "memory_index_entries_hash_check" CHECK ("memory_index_entries"."content_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "memory_index_entries_lifecycle_check" CHECK ("memory_index_entries"."lifecycle" IN ('active','stale','cleanup_pending','deleted'))
);
--> statement-breakpoint
CREATE TABLE "memory_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"type" text NOT NULL,
	"current_version" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"body" text,
	"body_hash" text,
	"applicability" jsonb NOT NULL,
	"scope" text NOT NULL,
	"source_task_id" uuid,
	"source_version_id" text,
	"source_reflection_id" uuid,
	"source_candidate_id" uuid,
	"source_candidate_version" integer,
	"evidence_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"uncertainties" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"confirmation_reason" text,
	"confirmed_version" integer,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updated_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "memory_records_team_id_key" UNIQUE("team_id","id"),
	CONSTRAINT "memory_records_source_event_key" UNIQUE("team_id","source_version_id"),
	CONSTRAINT "memory_records_version_check" CHECK ("memory_records"."current_version" >= 1),
	CONSTRAINT "memory_records_type_check" CHECK ("memory_records"."type" IN ('account_preference','task_fact','candidate','confirmed_experience')),
	CONSTRAINT "memory_records_status_check" CHECK ("memory_records"."status" IN ('active','disabled','pending_reconfirmation','deleted')),
	CONSTRAINT "memory_records_platform_check" CHECK ("memory_records"."platform" = 'douyin'),
	CONSTRAINT "memory_records_hash_check" CHECK ("memory_records"."body_hash" IS NULL OR "memory_records"."body_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "memory_records_applicability_check" CHECK (jsonb_typeof("memory_records"."applicability") = 'object' AND "memory_records"."applicability"->>'accountId' = "memory_records"."account_id"::text AND "memory_records"."applicability"->>'platform' = "memory_records"."platform" AND jsonb_typeof("memory_records"."applicability"->'roles') = 'array' AND jsonb_typeof("memory_records"."applicability"->'purposes') = 'array'),
	CONSTRAINT "memory_records_confirmation_check" CHECK (("memory_records"."confirmed_by" IS NULL AND "memory_records"."confirmed_at" IS NULL AND "memory_records"."confirmation_reason" IS NULL AND "memory_records"."confirmed_version" IS NULL) OR ("memory_records"."confirmed_by" IS NOT NULL AND "memory_records"."confirmed_at" IS NOT NULL AND length(btrim("memory_records"."confirmation_reason")) > 0 AND "memory_records"."confirmed_version" IS NOT NULL AND "memory_records"."confirmed_version" <= "memory_records"."current_version")),
	CONSTRAINT "memory_records_deleted_check" CHECK (("memory_records"."status" = 'deleted') = ("memory_records"."deleted_at" IS NOT NULL AND "memory_records"."body" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "memory_sync_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"memory_id" uuid NOT NULL,
	"target_version" integer NOT NULL,
	"action" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"next_run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_owner" text,
	"lease_token" uuid,
	"lease_expires_at" timestamp with time zone,
	"target_scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_error" jsonb,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "memory_sync_jobs_memory_version_action_key" UNIQUE("memory_id","target_version","action"),
	CONSTRAINT "memory_sync_jobs_action_check" CHECK ("memory_sync_jobs"."action" IN ('upsert','disable','delete','cleanup')),
	CONSTRAINT "memory_sync_jobs_status_check" CHECK ("memory_sync_jobs"."status" IN ('pending','running','succeeded','failed')),
	CONSTRAINT "memory_sync_jobs_lease_check" CHECK (("memory_sync_jobs"."status" = 'running') = ("memory_sync_jobs"."lease_owner" IS NOT NULL AND "memory_sync_jobs"."lease_token" IS NOT NULL AND "memory_sync_jobs"."lease_expires_at" IS NOT NULL)),
	CONSTRAINT "memory_sync_jobs_finish_check" CHECK (("memory_sync_jobs"."status" IN ('succeeded','failed')) = ("memory_sync_jobs"."finished_at" IS NOT NULL)),
	CONSTRAINT "memory_sync_jobs_count_check" CHECK ("memory_sync_jobs"."target_version" >= 1 AND "memory_sync_jobs"."attempt_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "memory_versions" (
	"memory_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"body" text,
	"body_hash" text,
	"applicability" jsonb NOT NULL,
	"evidence_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"uncertainties" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"confirmation" jsonb,
	"changed_by" uuid,
	"change_reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "memory_versions_pk" UNIQUE("memory_id","version"),
	CONSTRAINT "memory_versions_version_check" CHECK ("memory_versions"."version" >= 1),
	CONSTRAINT "memory_versions_body_hash_check" CHECK (("memory_versions"."body" IS NULL AND "memory_versions"."body_hash" IS NULL) OR ("memory_versions"."body" IS NOT NULL AND "memory_versions"."body_hash" ~ '^[a-f0-9]{64}$')),
	CONSTRAINT "memory_versions_confirmation_check" CHECK ("memory_versions"."confirmation" IS NULL OR (jsonb_typeof("memory_versions"."confirmation") = 'object' AND length(btrim("memory_versions"."confirmation"->>'reason')) > 0 AND "memory_versions"."confirmation"->>'actorId' IS NOT NULL AND "memory_versions"."confirmation"->>'at' IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "memory_context_refs" ADD CONSTRAINT "memory_context_refs_step_fk" FOREIGN KEY ("step_id") REFERENCES "public"."execution_steps"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_context_refs" ADD CONSTRAINT "memory_context_refs_version_fk" FOREIGN KEY ("memory_id","memory_version") REFERENCES "public"."memory_versions"("memory_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_index_entries" ADD CONSTRAINT "memory_index_entries_memory_fk" FOREIGN KEY ("team_id","memory_id") REFERENCES "public"."memory_records"("team_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_index_entries" ADD CONSTRAINT "memory_index_entries_version_fk" FOREIGN KEY ("memory_id","version") REFERENCES "public"."memory_versions"("memory_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_index_entries" ADD CONSTRAINT "memory_index_entries_job_fk" FOREIGN KEY ("job_id") REFERENCES "public"."memory_sync_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_records" ADD CONSTRAINT "memory_records_confirmed_by_members_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_records" ADD CONSTRAINT "memory_records_deleted_by_members_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_records" ADD CONSTRAINT "memory_records_team_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_records" ADD CONSTRAINT "memory_records_account_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_records" ADD CONSTRAINT "memory_records_task_fk" FOREIGN KEY ("source_task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_sync_jobs" ADD CONSTRAINT "memory_sync_jobs_team_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_sync_jobs" ADD CONSTRAINT "memory_sync_jobs_memory_fk" FOREIGN KEY ("team_id","memory_id") REFERENCES "public"."memory_records"("team_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_versions" ADD CONSTRAINT "memory_versions_changed_by_members_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_versions" ADD CONSTRAINT "memory_versions_memory_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memory_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_index_entries_memory_idx" ON "memory_index_entries" USING btree ("team_id","memory_id","version");--> statement-breakpoint
CREATE INDEX "memory_records_account_status_idx" ON "memory_records" USING btree ("team_id","account_id","status","type");--> statement-breakpoint
CREATE INDEX "memory_sync_jobs_due_idx" ON "memory_sync_jobs" USING btree ("next_run_at") WHERE "memory_sync_jobs"."status" IN ('pending','running');