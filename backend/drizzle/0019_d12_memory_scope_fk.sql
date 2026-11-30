ALTER TABLE "memory_records" DROP CONSTRAINT "memory_records_account_fk";
--> statement-breakpoint
ALTER TABLE "memory_records" ADD CONSTRAINT "memory_records_account_fk" FOREIGN KEY ("team_id","account_id") REFERENCES "public"."accounts"("team_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
