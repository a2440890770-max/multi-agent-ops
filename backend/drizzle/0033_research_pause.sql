DO $$
DECLARE
  definition text := pg_get_functiondef('public.research_step_guard_v16()'::regprocedure);
BEGIN
  IF position($old$'analysis_failed','ready_for_content'$old$ IN definition) = 0 THEN
    RAISE EXCEPTION 'expected research step decision guard not found';
  END IF;
  EXECUTE replace(
    definition,
    $old$'analysis_failed','ready_for_content'$old$,
    $new$'analysis_failed','retry_research','research_paused','ready_for_content'$new$
  );
END $$;
