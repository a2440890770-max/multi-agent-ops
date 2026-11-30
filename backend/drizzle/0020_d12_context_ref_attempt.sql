ALTER TABLE "memory_context_refs" DROP CONSTRAINT "memory_context_refs_step_fk";
--> statement-breakpoint
ALTER TABLE "memory_context_refs" ADD COLUMN "attempt_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "memory_context_refs" ADD CONSTRAINT "memory_context_refs_step_fk" FOREIGN KEY ("attempt_id","step_id") REFERENCES "public"."execution_steps"("attempt_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_context_refs" ADD CONSTRAINT "memory_context_refs_input_fk" FOREIGN KEY ("attempt_id","step_id","input_snapshot_id") REFERENCES "public"."execution_steps"("attempt_id","id","input_snapshot_id") ON DELETE no action ON UPDATE no action;