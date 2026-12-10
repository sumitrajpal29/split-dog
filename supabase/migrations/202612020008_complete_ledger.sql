begin;

-- Map legacy device IDs (including non-UUID IDs) into stable owner-scoped keys.
create function public.import_device_ledger(p_ledger jsonb, p_self text)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  caller uuid := auth.uid();
  gid uuid := md5(caller::text || ':' || (p_ledger->>'id'))::uuid;
  e jsonb;
  eid uuid;
  stamp timestamptz;
  shares jsonb;
begin
  if caller is null or nullif(p_self,'') is null then raise exception 'Choose your membership'; end if;
  insert into public.groups(id,created_by,name,kind) values(gid,caller,p_ledger->>'name',coalesce(p_ledger->>'kind','named'))
    on conflict do nothing;
  if not found then
    if exists(select 1 from public.groups where id=gid and created_by=caller) then return gid; end if;
    raise exception 'Ledger ID unavailable';
  end if;
  insert into public.group_members(group_id,id,display_name,user_id)
    select gid, md5(m->>'id')::uuid, m->>'name', case when m->>'id'=p_self then caller end
    from jsonb_array_elements(p_ledger->'members') m;
  if not exists(select 1 from public.group_members where group_id=gid and user_id=caller) then raise exception 'Unknown member'; end if;
  for e in select * from jsonb_array_elements(p_ledger->'entries') loop
    eid := md5(e->>'id')::uuid;
    stamp := to_timestamp((e->>'createdAt')::double precision/1000);
    if e->>'kind'='payment' then
      insert into public.repayments(group_id,id,from_member_id,to_member_id,amount_paise,created_at)
        values(gid,eid,md5(e->>'from')::uuid,md5(e->>'to')::uuid,(e->>'amount')::bigint,stamp);
    elsif e->>'kind'='expense' then
      select jsonb_agg(jsonb_build_object('member_id',md5(s->>'member')::uuid,'amount_paise',s->'amount',
        'percentage_basis_points',case when e->>'mode'='Percent' then ((e->'values'->>(s->>'member'))::numeric*100)::int end))
      into shares from jsonb_array_elements(e->'shares') s;
      perform public.save_group_expense(gid,eid,md5(e->>'payer')::uuid,e->>'description',(e->>'amount')::bigint,
        lower(e->>'mode'),coalesce((e->>'spentOn')::date,(stamp at time zone 'Asia/Kolkata')::date),shares);
      update public.expenses set created_at=stamp where group_id=gid and id=eid;
    else raise exception 'Unknown ledger entry'; end if;
  end loop;
  return gid;
end;
$$;
create table public.repayment_funding (
  owner_id uuid not null default auth.uid() references auth.users on delete cascade,
  group_id uuid not null, repayment_id uuid not null, account_id uuid not null,
  primary key(owner_id,group_id,repayment_id),
  foreign key(group_id,repayment_id) references public.repayments(group_id,id) on delete cascade,
  foreign key(owner_id,account_id) references public.money_accounts(owner_id,id)
);
alter table public.repayment_funding enable row level security;
revoke all on public.repayment_funding from public,anon,authenticated;
grant select on public.repayment_funding to authenticated;
create policy own_payment_accounts on public.repayment_funding for select to authenticated using(owner_id=(select auth.uid()));

create function public.record_split_payment(p_group uuid,p_id uuid,p_from uuid,p_to uuid,p_amount bigint,p_account uuid default null)
returns void language plpgsql security definer set search_path='' as $$
declare caller uuid := auth.uid(); self_member uuid; existing public.repayments;
begin
  select id into self_member from public.group_members where group_id=p_group and user_id=caller;
  if self_member is null then raise exception 'Membership required'; end if;
  perform 1 from public.groups where id=p_group for update;
  select * into existing from public.repayments where group_id=p_group and id=p_id;
  if found then
    if (existing.from_member_id,existing.to_member_id,existing.amount_paise) is distinct from (p_from,p_to,p_amount)
      then raise exception 'This payment ID is already in use'; end if;
    return;
  end if;
  if not exists(select 1 from public.group_balances(p_group) where member_id=p_from and balance_paise<=-p_amount)
     or not exists(select 1 from public.group_balances(p_group) where member_id=p_to and balance_paise>=p_amount)
    then raise exception 'Balance has changed. Check the outstanding amount'; end if;
  insert into public.repayments(group_id,id,from_member_id,to_member_id,amount_paise) values(p_group,p_id,p_from,p_to,p_amount);
  if p_account is not null then
    if self_member not in(p_from,p_to) then raise exception 'Choose an account only for your own payment'; end if;
    insert into public.repayment_funding(owner_id,group_id,repayment_id,account_id) values(caller,p_group,p_id,p_account);
  end if;
end;
$$;
revoke all on function public.import_device_ledger(jsonb,text),public.record_split_payment(uuid,uuid,uuid,uuid,bigint,uuid) from public,anon,authenticated;
grant execute on function public.import_device_ledger(jsonb,text),public.record_split_payment(uuid,uuid,uuid,uuid,bigint,uuid) to authenticated;

create table public.holdings (
  owner_id uuid not null default auth.uid() references auth.users on delete cascade,
  id uuid not null, name text not null check(length(trim(name)) between 1 and 100),
  kind text not null check(kind in ('investment','asset','liability')),
  primary key(owner_id,id)
);
create table public.holding_entries (
  owner_id uuid not null default auth.uid() references auth.users on delete cascade,
  id uuid not null, holding_id uuid not null, posted_on date not null,
  kind text not null check(kind in ('valuation','contribution','withdrawal')),
  amount_paise bigint not null check(amount_paise between 0 and 9007199254740991),
  bank_id uuid, bank_kind text generated always as ('bank'::text) stored,
  check((kind='valuation')=(bank_id is null)),
  primary key(owner_id,id),
  foreign key(owner_id,holding_id) references public.holdings(owner_id,id),
  foreign key(owner_id,bank_id,bank_kind) references public.money_accounts(owner_id,id,kind)
);
create unique index holding_daily_value on public.holding_entries(owner_id,holding_id,posted_on) where kind='valuation';
create index holding_history on public.holding_entries(owner_id,holding_id,posted_on desc);
alter table public.holdings enable row level security;
alter table public.holding_entries enable row level security;
revoke all on public.holdings,public.holding_entries from public,anon,authenticated;
grant select on public.holdings,public.holding_entries to authenticated;
grant insert(id,name,kind) on public.holdings to authenticated;
grant insert(id,holding_id,kind,posted_on,amount_paise,bank_id) on public.holding_entries to authenticated;
create policy own_holdings on public.holdings for all to authenticated using(owner_id=(select auth.uid())) with check(owner_id=(select auth.uid()));
create policy own_entries on public.holding_entries for all to authenticated using(owner_id=(select auth.uid()))
  with check(owner_id=(select auth.uid()) and (kind='valuation' or exists(
    select 1 from public.holdings h where h.id=holding_id and h.owner_id=(select auth.uid()) and h.kind='investment')));
create trigger holding_change after insert on public.holdings for each row execute function split_dog_private.notify_private_budget_change();
create trigger valuation_change after insert on public.holding_entries for each row execute function split_dog_private.notify_private_budget_change();

alter table public.income_entries add column account_id uuid,
  add foreign key(owner_id,account_id) references public.money_accounts(owner_id,id);
grant insert(account_id),update(account_id) on public.income_entries to authenticated;
alter table public.money_accounts add column opened_on date not null default '-infinity'::date;
alter table public.money_accounts alter column opened_on set default current_date;
grant insert(opened_on) on public.money_accounts to authenticated;

create table public.split_funding (
  owner_id uuid not null default auth.uid() references auth.users on delete cascade,
  group_id uuid not null, expense_id uuid not null, account_id uuid not null,
  primary key(owner_id,group_id,expense_id),
  foreign key(group_id,expense_id) references public.expenses(group_id,id) on delete cascade,
  foreign key(owner_id,account_id) references public.money_accounts(owner_id,id)
);
alter table public.split_funding enable row level security;
revoke all on public.split_funding from public,anon,authenticated;
grant select on public.split_funding to authenticated;
grant insert(owner_id,group_id,expense_id,account_id) on public.split_funding to authenticated;
create policy own_split_funding on public.split_funding for all to authenticated
 using(owner_id=(select auth.uid())) with check(owner_id=(select auth.uid()) and exists(
   select 1 from public.expenses e join public.group_members m on m.group_id=e.group_id and m.id=e.payer_id
   where e.group_id=split_funding.group_id and e.id=split_funding.expense_id and m.user_id=(select auth.uid())));
create trigger split_funding_change after insert on public.split_funding for each row execute function split_dog_private.notify_private_budget_change();

create function public.account_balances_on(p_day date)
returns table(owner_id uuid,id uuid,name text,kind text,balance_paise text)
language sql stable security invoker set search_path='' as $$
 with changes as (
  select owner_id,account_id,-amount_paise as delta from public.personal_expenses where spent_on<=p_day
  union all select f.owner_id,f.account_id,-e.amount_paise from public.split_funding f join public.expenses e
    on (e.group_id,e.id)=(f.group_id,f.expense_id)
    join public.group_members payer on (payer.group_id,payer.id)=(e.group_id,e.payer_id) and payer.user_id=f.owner_id
    where e.spent_on<=p_day
  union all select f.owner_id,f.account_id,case when m.id=r.from_member_id then -r.amount_paise else r.amount_paise end
    from public.repayment_funding f join public.repayments r on (r.group_id,r.id)=(f.group_id,f.repayment_id)
    join public.group_members m on m.group_id=f.group_id and m.user_id=f.owner_id
    where (r.created_at at time zone 'Asia/Kolkata')::date<=p_day
  union all select owner_id,account_id,amount_paise from public.income_entries where received_on<=p_day
  union all select owner_id,from_id,-amount_paise from public.money_transfers where paid_on<=p_day
  union all select owner_id,to_id,amount_paise from public.money_transfers where paid_on<=p_day
  union all select owner_id,deposit_account_id,principal_paise from public.loans where started_on<=p_day
  union all select owner_id,payment_account_id,-(principal_paise+charges_paise) from public.loan_installments where paid_on<=p_day
  union all select owner_id,bank_id,case when kind='withdrawal' then amount_paise else -amount_paise end
    from public.holding_entries where bank_id is not null and posted_on<=p_day
 )
 select a.owner_id,a.id,a.name,a.kind,(a.opening_paise+case when a.kind='card' then -1 else 1 end*coalesce(sum(c.delta),0))::text
 from public.money_accounts a left join changes c on (a.owner_id,a.id)=(c.owner_id,c.account_id)
 where a.opened_on<=p_day group by a.owner_id,a.id
$$;
create or replace view public.money_account_balances with(security_invoker=true) as
 select * from public.account_balances_on((now() at time zone 'Asia/Kolkata')::date);

create function public.my_net_worth(p_day date)
returns table(name text,kind text,value_paise text,valued_on date)
language sql stable security invoker set search_path='' as $$
 select a.name,a.kind,(case when a.kind='card' then -1 else 1 end*a.balance_paise::numeric)::text,null::date
 from public.account_balances_on(p_day) a
 union all
 select l.name,'loan',(-l.principal_paise+coalesce(sum(i.principal_paise),0))::text,null::date
 from public.loans l left join public.loan_installments i on (i.owner_id,i.loan_id)=(l.owner_id,l.id) and i.paid_on<=p_day
 where l.started_on<=p_day group by l.owner_id,l.id
 union all
 select h.name,h.kind,((case when h.kind='liability' then -1 else 1 end)*
   (coalesce(v.amount_paise,0)+coalesce(f.delta,0)))::text,v.posted_on
 from public.holdings h left join lateral (
   select posted_on,amount_paise from public.holding_entries where owner_id=h.owner_id and holding_id=h.id
     and kind='valuation' and posted_on<=p_day order by posted_on desc limit 1
 ) v on true left join lateral (
   select sum(case when kind='withdrawal' then -amount_paise else amount_paise end) delta from public.holding_entries
   where owner_id=h.owner_id and holding_id=h.id and kind!='valuation' and posted_on<=p_day and posted_on>coalesce(v.posted_on,'-infinity'::date)
 ) f on true where v.posted_on is not null or f.delta is not null
 union all
 select 'Group balances','split',sum(amount)::text,null::date from (
   select (case when e.payer_id=m.id then e.amount_paise else 0 end)-coalesce(s.amount_paise,0) amount
   from public.group_members m join public.expenses e on e.group_id=m.group_id and e.spent_on<=p_day
   left join public.expense_shares s on (s.group_id,s.expense_id,s.member_id)=(m.group_id,e.id,m.id)
   where m.user_id=(select auth.uid())
   union all select case when r.from_member_id=m.id then r.amount_paise else -r.amount_paise end
   from public.group_members m join public.repayments r on r.group_id=m.group_id and m.id in(r.from_member_id,r.to_member_id)
   where m.user_id=(select auth.uid()) and (r.created_at at time zone 'Asia/Kolkata')::date<=p_day
 ) x having sum(amount)<>0
$$;
revoke all on function public.account_balances_on(date),public.my_net_worth(date) from public,anon,authenticated;
grant execute on function public.account_balances_on(date),public.my_net_worth(date) to authenticated;

-- PostgREST merge-upserts include the supplied conflict columns in their update list.
-- Existing owner policies apply to both the source and the resulting row.
grant update(owner_id) on public.payment_profiles to authenticated;
grant update(owner_id,month_start) on public.monthly_budget_overrides to authenticated;
grant update(owner_id,group_id,expense_id) on public.shared_expense_notes to authenticated;

create table split_dog_private.member_invites (
  token uuid primary key default gen_random_uuid(), group_id uuid not null, member_id uuid not null,
  expires_at timestamptz not null default now()+interval '1 day',
  unique(group_id,member_id),
  foreign key(group_id,member_id) references public.group_members(group_id,id) on delete cascade
);
alter table split_dog_private.member_invites enable row level security;
revoke all on split_dog_private.member_invites from public,anon,authenticated;
create function public.invite_split_member(p_group uuid,p_member uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare result uuid;
begin
  if not exists(select 1 from public.groups g join public.group_members m on m.group_id=g.id
    where g.id=p_group and g.created_by=auth.uid() and m.id=p_member and m.user_id is null)
    then raise exception 'Only the creator can invite an unclaimed member'; end if;
  insert into split_dog_private.member_invites(group_id,member_id) values(p_group,p_member)
    on conflict(group_id,member_id) do update set token=gen_random_uuid(),expires_at=now()+interval '1 day'
    returning token into result;
  return result;
end;
$$;
create function public.accept_split_invite(p_token uuid)
returns void language plpgsql security definer set search_path='' as $$
declare invite split_dog_private.member_invites;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  delete from split_dog_private.member_invites where token=p_token and expires_at>now() returning * into invite;
  if not found then raise exception 'Invalid or expired invitation'; end if;
  update public.group_members set user_id=auth.uid() where group_id=invite.group_id and id=invite.member_id and user_id is null;
  if not found then raise exception 'Member already linked'; end if;
end;
$$;
revoke all on function public.invite_split_member(uuid,uuid),public.accept_split_invite(uuid) from public,anon,authenticated;
grant execute on function public.invite_split_member(uuid,uuid),public.accept_split_invite(uuid) to authenticated;
commit;
