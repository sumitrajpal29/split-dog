begin;

alter table public.personal_expenses
  add column category text check (category ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  add column payment_medium text check (payment_medium ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  add column mood text check (mood ~ '^[a-z0-9][a-z0-9_-]{0,39}$');

grant insert (category, payment_medium, mood), update (category, payment_medium, mood)
  on public.personal_expenses to authenticated;

-- Each member can annotate the same split privately.
create table public.shared_expense_notes (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  group_id uuid not null,
  expense_id uuid not null,
  category text check (category ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  payment_medium text check (payment_medium ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  mood text check (mood ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  primary key (owner_id, group_id, expense_id),
  foreign key (group_id, expense_id) references public.expenses (group_id, id) on delete cascade
);

create index shared_expense_notes_expense_idx
  on public.shared_expense_notes (group_id, expense_id);

alter table public.shared_expense_notes enable row level security;
revoke all on public.shared_expense_notes from public, anon, authenticated;
grant select, delete on public.shared_expense_notes to authenticated;
grant insert (owner_id, group_id, expense_id, category, payment_medium, mood),
  update (category, payment_medium, mood) on public.shared_expense_notes to authenticated;

create policy shared_expense_notes_owner_access
  on public.shared_expense_notes for all to authenticated
  using (
    owner_id = (select auth.uid())
    and group_id in (select split_dog_private.my_group_ids())
  )
  with check (
    owner_id = (select auth.uid())
    and group_id in (select split_dog_private.my_group_ids())
  );

create table public.income_entries (
  id uuid primary key,
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  description text not null check (length(btrim(description)) between 1 and 100),
  amount_paise bigint not null check (amount_paise between 1 and 9007199254740991),
  received_on date not null,
  created_at timestamptz not null default statement_timestamp()
);

create index income_entries_owner_activity_idx
  on public.income_entries (owner_id, received_on desc, id desc);

alter table public.income_entries enable row level security;
revoke all on public.income_entries from public, anon, authenticated;
grant select, delete on public.income_entries to authenticated;
grant insert (id, description, amount_paise, received_on),
  update (description, amount_paise, received_on) on public.income_entries to authenticated;

create policy income_entries_owner_access
  on public.income_entries for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

-- Presence of a row overrides the opening balance. Deleting it restores automatic carryover.
create table public.monthly_budget_overrides (
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  month_start date not null check (extract(day from month_start) = 1),
  opening_balance_paise bigint not null
    check (opening_balance_paise between -9007199254740991 and 9007199254740991),
  primary key (owner_id, month_start)
);

alter table public.monthly_budget_overrides enable row level security;
revoke all on public.monthly_budget_overrides from public, anon, authenticated;
grant select, delete on public.monthly_budget_overrides to authenticated;
grant insert (owner_id, month_start, opening_balance_paise),
  update (opening_balance_paise) on public.monthly_budget_overrides to authenticated;

create policy monthly_budget_overrides_owner_access
  on public.monthly_budget_overrides for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create function split_dog_private.notify_private_budget_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform realtime.send('{}'::jsonb, 'ledger_changed',
    'split-dog:personal:' || coalesce(new.owner_id, old.owner_id)::text, true);
  return null;
end;
$$;

revoke all on function split_dog_private.notify_private_budget_change() from public, anon, authenticated;

create trigger shared_expense_notes_notify
  after insert or update or delete on public.shared_expense_notes
  for each row execute function split_dog_private.notify_private_budget_change();
create trigger income_entries_notify
  after insert or update or delete on public.income_entries
  for each row execute function split_dog_private.notify_private_budget_change();
create trigger monthly_budget_overrides_notify
  after insert or update or delete on public.monthly_budget_overrides
  for each row execute function split_dog_private.notify_private_budget_change();

commit;
