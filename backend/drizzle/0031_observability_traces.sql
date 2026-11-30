ALTER TABLE "execution_attempts" ADD COLUMN "langfuse_trace_id" text;--> statement-breakpoint
ALTER TABLE "execution_attempts" ADD COLUMN "langfuse_trace_url" text;--> statement-breakpoint
ALTER TABLE "execution_attempts" ADD COLUMN "observability_state" text DEFAULT 'disabled' NOT NULL;--> statement-breakpoint
ALTER TABLE "execution_attempts" ADD COLUMN "observability_error" text;--> statement-breakpoint
ALTER TABLE "execution_attempts" ADD COLUMN "observability_attempted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "execution_steps" ADD COLUMN "langfuse_trace_id" text;--> statement-breakpoint
ALTER TABLE "execution_steps" ADD COLUMN "langfuse_trace_url" text;--> statement-breakpoint
ALTER TABLE "execution_steps" ADD COLUMN "observability_state" text DEFAULT 'disabled' NOT NULL;--> statement-breakpoint
ALTER TABLE "execution_steps" ADD COLUMN "observability_error" text;--> statement-breakpoint
ALTER TABLE "execution_steps" ADD COLUMN "observability_attempted_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "execution_steps_langfuse_trace_idx" ON "execution_steps" USING btree ("langfuse_trace_id");