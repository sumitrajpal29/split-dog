begin;

create schema if not exists split_dog_private;
revoke all on schema split_dog_private from public, anon, authenticated;
grant usage on schema split_dog_private to authenticated;

create function split_dog_private.set_expense_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := statement_timestamp();
  return new;
end;
$$;

revoke all on function split_dog_private.set_expense_updated_at()
  from public, anon, authenticated;

create table public.personal_expenses (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  description text not null check (length(btrim(description)) between 1 and 100),
  amount_paise bigint not null check (amount_paise between 1 and 1000000000),
  spent_on date not null,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp()
);

create index personal_expenses_owner_activity_idx
  on public.personal_expenses (owner_id, spent_on desc, id desc);

create trigger personal_expenses_set_updated_at
  before update on public.personal_expenses
  for each row execute function split_dog_private.set_expense_updated_at();

alter table public.personal_expenses enable row level security;
revoke all on table public.personal_expenses from public, anon, authenticated;
grant select, delete on table public.personal_expenses to authenticated;
grant insert (id, description, amount_paise, spent_on),
  update (description, amount_paise, spent_on)
  on table public.personal_expenses to authenticated;

create policy personal_expenses_owner_access
  on public.personal_expenses for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

alter table public.expenses
  add column spent_on date,
  add column updated_at timestamptz;

-- Existing expenses have only a timestamp. Use India time for the INR ledger.
update public.expenses
set spent_on = (created_at at time zone 'Asia/Kolkata')::date,
    updated_at = created_at;

alter table public.expenses
  alter column spent_on set not null,
  alter column updated_at set default statement_timestamp(),
  alter column updated_at set not null;

create trigger expenses_set_updated_at
  before update on public.expenses
  for each row execute function split_dog_private.set_expense_updated_at();

create index expenses_group_activity_idx
  on public.expenses (group_id, spent_on desc, id desc);
create index repayments_group_activity_idx
  on public.repayments (group_id, created_at desc, id desc);
create index group_members_user_groups_idx
  on public.group_members (user_id, group_id);

-- Resolve the caller's memberships without recursively applying group_members RLS.
create function split_dog_private.my_group_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select group_id
  from public.group_members
  where user_id = (select auth.uid());
$$;

revoke all on function split_dog_private.my_group_ids() from public, anon, authenticated;
grant execute on function split_dog_private.my_group_ids() to authenticated;

grant select on public.groups, public.group_members, public.expenses,
  public.expense_shares, public.repayments to authenticated;

create policy groups_member_read on public.groups for select to authenticated
  using (id in (select split_dog_private.my_group_ids()));
create policy group_members_member_read on public.group_members for select to authenticated
  using (group_id in (select split_dog_private.my_group_ids()));
create policy expenses_member_read on public.expenses for select to authenticated
  using (group_id in (select split_dog_private.my_group_ids()));
create policy expense_shares_member_read on public.expense_shares for select to authenticated
  using (group_id in (select split_dog_private.my_group_ids()));
create policy repayments_member_read on public.repayments for select to authenticated
  using (group_id in (select split_dog_private.my_group_ids()));

commit;
