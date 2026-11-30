ALTER TABLE "memory_records" DROP CONSTRAINT "memory_records_status_check";--> statement-breakpoint
UPDATE "memory_records" SET "status" = 'disabled' WHERE "status" = 'pending_reconfirmation';--> statement-breakpoint
ALTER TABLE "memory_records" ADD CONSTRAINT "memory_records_status_check" CHECK ("memory_records"."status" IN ('active','disabled','deleted'));