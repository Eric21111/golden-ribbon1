-- A stale user-supplied count needs fresh input. Replaying the same transaction
-- cannot correct it. Reserve serialization_failure for actual database conflicts.
do $migration$
declare
  definition text := pg_get_functiondef('public.record_branch_stock_action(uuid,uuid,text,numeric,numeric,text,text)'::regprocedure);
  marker text := $$raise exception 'Stock changed. Review the new available quantity.' using errcode='40001';$$;
begin
  if position(marker in definition) = 0 then
    raise exception 'Expected branch stock stale-count guard was not found';
  end if;
  execute replace(definition, marker, replace(marker, '40001', '22023'));
end
$migration$;
