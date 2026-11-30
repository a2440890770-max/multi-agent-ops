CREATE TABLE "memory_preference_extractions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"source_hash" text NOT NULL,
	"sources" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"suggestions" jsonb,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"lease_token" uuid,
	"lease_expires_at" timestamp with time zone,
	"next_run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
	CONSTRAINT "memory_preference_extractions_source_key" UNIQUE("task_id","source_hash"),
	CONSTRAINT "memory_preference_extractions_status_check" CHECK ("memory_preference_extractions"."status" IN ('pending','running','succeeded','failed')),
	CONSTRAINT "memory_preference_extractions_hash_check" CHECK ("memory_preference_extractions"."source_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "memory_preference_extractions_count_check" CHECK ("memory_preference_extractions"."attempt_count" >= 0),
	CONSTRAINT "memory_preference_extractions_lease_check" CHECK (("memory_preference_extractions"."status" = 'running') = ("memory_preference_extractions"."lease_token" IS NOT NULL AND "memory_preference_extractions"."lease_expires_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "memory_records" ADD COLUMN "provenance" jsonb DEFAULT '{"extractionId":null,"sources":[],"citations":[],"evidence":[]}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "memory_versions" ADD COLUMN "provenance" jsonb DEFAULT '{"extractionId":null,"sources":[],"citations":[],"evidence":[]}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "memory_preference_extractions" ADD CONSTRAINT "memory_preference_extractions_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_preference_extractions" ADD CONSTRAINT "memory_preference_extractions_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memory_preference_extractions_due_idx" ON "memory_preference_extractions" USING btree ("status","next_run_at");--> statement-breakpoint
CREATE UNIQUE INDEX "memory_records_candidate_confirmation_key" ON "memory_records" USING btree ("source_candidate_id","source_candidate_version") WHERE "memory_records"."type" = 'confirmed_experience' AND "memory_records"."source_candidate_id" IS NOT NULL;