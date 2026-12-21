create or replace function public.consume_map_weekly_view()
returns table (allowed boolean, view_count integer, weekly_limit integer, week_start date, is_enabled boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limit integer;
  v_enabled boolean;
  v_week_start date;
  v_count integer;
begin
  select s.weekly_limit, s.is_enabled into v_limit, v_enabled
  from public.map_usage_settings s where s.id = 1 for update;

  if not found then raise exception 'Map usage settings are not initialized'; end if;

  v_week_start := date_trunc('week', timezone('Asia/Tokyo', now()))::date;

  if not v_enabled then
    select coalesce(w.view_count, 0) into v_count
    from (select 1) seed
    left join public.map_usage_weekly w on w.week_start = v_week_start;
    return query select false, coalesce(v_count, 0), v_limit, v_week_start, false;
    return;
  end if;

  insert into public.map_usage_weekly (week_start, view_count, updated_at)
  values (v_week_start, 1, now())
  on conflict on constraint map_usage_weekly_pkey do update
    set view_count = least(public.map_usage_weekly.view_count + 1, v_limit + 1),
        updated_at = now()
  returning public.map_usage_weekly.view_count into v_count;

  return query select (v_count <= v_limit), v_count, v_limit, v_week_start, true;
end;
$$;

revoke all on function public.consume_map_weekly_view() from public, anon, authenticated;
grant execute on function public.consume_map_weekly_view() to service_role;
