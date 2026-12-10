begin;

alter table public.groups add column kind text not null default 'named'
  check (kind in ('named', 'one_off'));

-- The client keeps both IDs across attempts. Only the selected self member
-- is linked to the caller. All other names start as unclaimed participants.
create function public.create_quick_split(
  p_group_id uuid, p_expense_id uuid, p_self_member_id uuid, p_members jsonb,
  p_payer_id uuid, p_description text, p_amount_paise bigint,
  p_split_method text, p_spent_on date, p_shares jsonb
)
returns public.expenses
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  saved public.expenses;
begin
  if caller is null then
    raise exception 'Sign in to sync this split' using errcode = '42501';
  end if;

  insert into public.groups(id, name, created_by, kind)
  values (p_group_id, p_description, caller, 'one_off')
  on conflict (id) do nothing;

  if not found then
    select e.* into saved
    from public.groups g join public.expenses e on e.group_id = g.id
    join public.group_members m on m.group_id = g.id and m.user_id = caller
    where g.id = p_group_id and g.created_by = caller and g.kind = 'one_off'
      and e.id = p_expense_id;
    if not found then
      raise exception 'Split ID unavailable' using errcode = '23505';
    end if;
    return saved;
  end if;

  insert into public.group_members(group_id, id, display_name, user_id)
  select p_group_id, id, btrim(display_name),
         case when id = p_self_member_id then caller end
  from jsonb_to_recordset(p_members) as m(id uuid, display_name text);

  if (select count(*) from public.group_members where group_id = p_group_id) < 2
     or not exists (select 1 from public.group_members
                    where group_id = p_group_id and user_id = caller) then
    raise exception 'Include yourself and at least one other person' using errcode = '23514';
  end if;

  select * into saved from public.save_group_expense(
    p_group_id, p_expense_id, p_payer_id, p_description, p_amount_paise,
    p_split_method, p_spent_on, p_shares
  );
  return saved;
end;
$$;
revoke all on function public.create_quick_split(uuid,uuid,uuid,jsonb,uuid,text,bigint,text,date,jsonb)
  from public, anon, authenticated;
grant execute on function public.create_quick_split(uuid,uuid,uuid,jsonb,uuid,text,bigint,text,date,jsonb)
  to authenticated;

create table public.payment_profiles (
  owner_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  upi_id text check (length(upi_id) <= 255 and upi_id ~ '^[^[:space:]@]+@[^[:space:]@]+$'),
  share_with_participants boolean not null default false,
  check (upi_id is not null or not share_with_participants)
);
alter table public.payment_profiles enable row level security;
revoke all on public.payment_profiles from public, anon, authenticated;
grant select, delete on public.payment_profiles to authenticated;
grant insert (owner_id, upi_id, share_with_participants), update (upi_id, share_with_participants)
  on public.payment_profiles to authenticated;
create policy payment_profile_owner on public.payment_profiles for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

create function public.recipient_payment_details(p_group_id uuid, p_member_id uuid)
returns table(display_name text, upi_id text)
language sql stable security definer set search_path = ''
as $$
  select recipient.display_name, profile.upi_id
  from public.group_members recipient
  join public.payment_profiles profile on profile.owner_id = recipient.user_id
  where recipient.group_id = p_group_id and recipient.id = p_member_id
    and profile.share_with_participants
    and exists (select 1 from public.group_members viewer
                where viewer.group_id = p_group_id and viewer.user_id = auth.uid());
$$;
revoke all on function public.recipient_payment_details(uuid,uuid) from public, anon, authenticated;
grant execute on function public.recipient_payment_details(uuid,uuid) to authenticated;
commit;
