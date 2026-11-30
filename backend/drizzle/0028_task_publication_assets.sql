CREATE TABLE "publication_task_asset_sets" (
	"task_id" uuid PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL,
	"asset_ids" jsonb NOT NULL,
	CONSTRAINT "publication_task_asset_revision_check" CHECK ("publication_task_asset_sets"."revision">0)
);
--> statement-breakpoint
ALTER TABLE "publication_assets" ALTER COLUMN "content_version_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "publication_task_asset_sets" ADD CONSTRAINT "publication_task_asset_sets_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- Copy the current ordered selection without changing old version selections or originals.
INSERT INTO publication_task_asset_sets(task_id,revision,asset_ids)
SELECT s.task_id,s.revision,s.asset_ids FROM publication_asset_sets s
JOIN tasks t ON t.id=s.task_id AND t.current_content_version_id=s.content_version_id;
--> statement-breakpoint
CREATE FUNCTION publication_task_asset_set_guard_v28() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'task asset selections cannot be deleted' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM tasks WHERE id=NEW.task_id AND lifecycle='open' AND active_publish_operation_id IS NULL)
    OR (TG_OP='UPDATE' AND (NEW.task_id<>OLD.task_id OR NEW.revision<>OLD.revision+1))
    OR jsonb_typeof(NEW.asset_ids)<>'array' OR jsonb_array_length(NEW.asset_ids)>30 THEN
    RAISE EXCEPTION 'task asset selection is frozen or invalid' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(NEW.asset_ids) AS item(id)
    WHERE NOT EXISTS(SELECT 1 FROM publication_assets a JOIN tasks t ON t.id=NEW.task_id
      WHERE a.id::text=item.id AND a.task_id=t.id AND a.team_id=t.team_id))
    OR (SELECT count(*) FROM jsonb_array_elements_text(NEW.asset_ids))<>
       (SELECT count(DISTINCT value) FROM jsonb_array_elements_text(NEW.asset_ids)) THEN
    RAISE EXCEPTION 'task asset scope or order is invalid' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER publication_task_asset_set_history BEFORE INSERT OR UPDATE OR DELETE ON publication_task_asset_sets
FOR EACH ROW EXECUTE FUNCTION publication_task_asset_set_guard_v28();
--> statement-breakpoint
CREATE FUNCTION publication_preview_assets_guard_v28() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s publication_task_asset_sets; item jsonb;
BEGIN
  SELECT * INTO s FROM publication_task_asset_sets WHERE task_id=NEW.task_id;
  IF s.task_id IS NULL OR s.revision<>NEW.asset_revision
    OR (SELECT jsonb_agg(value->>'id' ORDER BY ordinality)
        FROM jsonb_array_elements(NEW.payload->'assets') WITH ORDINALITY) IS DISTINCT FROM s.asset_ids THEN
    RAISE EXCEPTION 'preview must freeze the current ordered task materials' USING ERRCODE='23514'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(NEW.payload->'assets') LOOP
    IF NOT EXISTS(SELECT 1 FROM publication_assets WHERE id::text=item->>'id'
      AND task_id=NEW.task_id AND team_id=NEW.team_id AND metadata=item) THEN
      RAISE EXCEPTION 'preview asset scope or original metadata mismatch' USING ERRCODE='23514'; END IF;
  END LOOP;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER publication_preview_task_assets BEFORE INSERT ON publication_previews
FOR EACH ROW EXECUTE FUNCTION publication_preview_assets_guard_v28();
