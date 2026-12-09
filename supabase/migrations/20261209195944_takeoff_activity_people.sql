-- Takeoff activity (roofcoil.com/takeoff-activity.html): who each account is and when it was
-- last signed in and active. Staff only; it reads auth.users, auth.sessions and
-- auth.refresh_tokens, which the browser cannot. It writes nothing. No IP addresses are returned.
create or replace function public.takeoff_activity_people()
returns table (
  user_id uuid,
  email text,
  name text,
  company text,
  phone text,
  signed_up_at timestamptz,
  confirmed_at timestamptz,
  last_sign_in_at timestamptz,
  last_seen_at timestamptz,
  devices jsonb,
  staff boolean
)
language plpgsql
stable
security definer
set search_path to ''
as $function$
begin
  if not public.is_staff() then
    raise exception 'staff only' using errcode = '42501';
  end if;
  return query
    select
      u.id,
      u.email::text,
      nullif(btrim(coalesce(u.raw_user_meta_data->>'name', c.name)), ''),
      nullif(btrim(u.raw_user_meta_data->>'company'), ''),
      nullif(btrim(coalesce(c.phone, u.raw_user_meta_data->>'phone')), ''),
      u.created_at,
      u.email_confirmed_at,
      u.last_sign_in_at,
      -- last seen: the latest sign-in, session refresh or token refresh on any RoofCoil tool
      greatest(u.last_sign_in_at, s.last_active, rt.last_refresh),
      coalesce(s.devices, '[]'::jsonb),
      exists (select 1 from public.staff st where st.id = u.id)
    from auth.users u
    left join public.customers c on c.id = u.id
    left join lateral (
      -- one entry per device still signed in (a session row goes away on sign-out)
      select
        max(greatest(se.created_at, se.updated_at, se.refreshed_at at time zone 'UTC')) as last_active,
        jsonb_agg(
          jsonb_build_object(
            'signed_in_at', se.created_at,
            'last_active_at', greatest(se.created_at, se.updated_at, se.refreshed_at at time zone 'UTC'),
            'user_agent', left(se.user_agent, 300)
          )
          order by greatest(se.created_at, se.updated_at, se.refreshed_at at time zone 'UTC') desc
        ) as devices
      from auth.sessions se
      where se.user_id = u.id
    ) s on true
    left join lateral (
      select max(r.updated_at) as last_refresh
      from auth.refresh_tokens r
      where r.user_id = u.id::text
    ) rt on true
    where u.deleted_at is null
      and not coalesce(u.is_anonymous, false);
end;
$function$;

comment on function public.takeoff_activity_people() is
  'Staff only (raises otherwise): every account with name, company, phone, sign-up, confirmation, last sign-in, last seen and the devices still signed in (user agent only, never the IP). Read by roofcoil.com/takeoff-activity.html.';

revoke all on function public.takeoff_activity_people() from public, anon;
grant execute on function public.takeoff_activity_people() to authenticated;
