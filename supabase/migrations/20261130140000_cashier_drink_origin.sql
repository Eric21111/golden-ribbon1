-- Main Branch Managers can see who created a cashier drink, and at which branch.
-- cashier_drink_creations stays unreadable. This function returns only the branch
-- name, cashier name, and time. It does not return the confirmation key, price,
-- or quantity. No stock or product rows are changed.
-- No explicit BEGIN/COMMIT: the Supabase CLI wraps this file in one transaction.

create function public.cashier_drink_origin(p_product_id uuid)
returns table (
  branch_name text,
  cashier_name text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_main_branch_manager() then
    raise exception 'Unauthorized: Main Branch Manager access is required.'
      using errcode = '42501';
  end if;

  return query
  select b.name, pr.full_name, c.created_at
  from public.cashier_drink_creations c
  join public.branches b on b.id = c.branch_id
  join public.profiles pr on pr.id = c.cashier_id
  where c.product_id = p_product_id
  order by c.created_at, c.cashier_id
  limit 1;
end;
$$;

revoke all on function public.cashier_drink_origin(uuid) from public, anon;
grant execute on function public.cashier_drink_origin(uuid) to authenticated;

comment on function public.cashier_drink_origin(uuid) is
  'Main Branch Manager only. Returns the originating branch and creating cashier for one cashier-created drink, without the confirmation key or request payload.';
