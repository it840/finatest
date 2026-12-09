-- Let admins view a user's 4-digit scan code. The code is kept (besides its hash) in scan_pins.pin_code;
-- the table has RLS on with no policies, so only these admin-checked functions can read it.
-- Codes set before this migration have no pin_code and must be changed once to become viewable.
alter table public.scan_pins add column if not exists pin_code text;

create or replace function public.set_scan_pin(p_user uuid, p_pin text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if not public.is_admin() then raise exception 'Only admins can set scan codes.'; end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4}$' then raise exception 'The scan code must be exactly 4 digits.'; end if;
  if exists (select 1 from public.scan_pins s where s.user_id <> p_user and s.pin_hash = crypt(p_pin, s.pin_hash)) then
    raise exception 'That code is already used by another user. Choose different digits.';
  end if;
  insert into public.scan_pins (user_id, pin_hash, pin_code, set_at, set_by)
  values (p_user, crypt(p_pin, gen_salt('bf', 6)), p_pin, now(), auth.uid())
  on conflict (user_id) do update set pin_hash = excluded.pin_hash, pin_code = excluded.pin_code, set_at = now(), set_by = auth.uid();
end $$;

create or replace function public.view_scan_pin(p_user uuid)
returns text language plpgsql security definer set search_path = public as $$
declare v text;
begin
  if not public.is_admin() then raise exception 'Only admins can view scan codes.'; end if;
  select pin_code into v from public.scan_pins where user_id = p_user;
  return v;
end $$;

drop function if exists public.scan_pin_status();
create function public.scan_pin_status()
returns table (user_id uuid, set_at timestamptz, viewable boolean) language sql security definer set search_path = public as $$
  select s.user_id, s.set_at, s.pin_code is not null from public.scan_pins s where public.is_admin()
$$;

revoke all on function public.view_scan_pin(uuid), public.scan_pin_status() from public, anon;
grant execute on function public.view_scan_pin(uuid), public.scan_pin_status() to authenticated;
