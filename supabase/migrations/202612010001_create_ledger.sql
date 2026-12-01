begin;

create table public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 100),
  currency text not null default 'INR' check (currency = 'INR'),
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now()
);

create table public.group_members (
  group_id uuid not null references public.groups (id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  user_id uuid references auth.users (id),
  display_name text not null check (length(btrim(display_name)) between 1 and 100),
  primary key (group_id, id),
  unique (group_id, user_id)
);

create table public.expenses (
  group_id uuid not null references public.groups (id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  payer_id uuid not null,
  description text not null check (length(btrim(description)) between 1 and 100),
  amount_paise bigint not null check (amount_paise between 1 and 1000000000),
  split_method text not null check (split_method in ('equal', 'exact', 'percent')),
  created_at timestamptz not null default now(),
  primary key (group_id, id),
  foreign key (group_id, payer_id) references public.group_members (group_id, id)
);

create table public.expense_shares (
  group_id uuid not null,
  expense_id uuid not null,
  member_id uuid not null,
  amount_paise bigint not null check (amount_paise between 0 and 1000000000),
  percentage_basis_points integer check (percentage_basis_points between 0 and 10000),
  primary key (group_id, expense_id, member_id),
  foreign key (group_id, expense_id) references public.expenses (group_id, id) on delete cascade,
  foreign key (group_id, member_id) references public.group_members (group_id, id)
);

create table public.repayments (
  group_id uuid not null references public.groups (id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  from_member_id uuid not null,
  to_member_id uuid not null,
  amount_paise bigint not null check (amount_paise between 1 and 9007199254740991),
  created_at timestamptz not null default now(),
  primary key (group_id, id),
  check (from_member_id <> to_member_id),
  foreign key (group_id, from_member_id) references public.group_members (group_id, id),
  foreign key (group_id, to_member_id) references public.group_members (group_id, id)
);

alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.expenses enable row level security;
alter table public.expense_shares enable row level security;
alter table public.repayments enable row level security;

revoke all on table public.groups, public.group_members, public.expenses,
  public.expense_shares, public.repayments from public, anon, authenticated;

create function public.split_dog_status()
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select 'split-dog-v1'::text;
$$;

revoke all on function public.split_dog_status() from public, anon, authenticated;
grant execute on function public.split_dog_status() to anon, authenticated;

commit;
