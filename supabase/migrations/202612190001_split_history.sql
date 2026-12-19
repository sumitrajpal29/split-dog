begin;

create table public.split_history (
  id bigint generated always as identity primary key,
  group_id uuid not null references public.groups(id) on delete cascade,
  expense_id uuid not null,
  actor text not null,
  action text not null,
  happened_at timestamptz not null default statement_timestamp(),
  previous jsonb,
  current_entry jsonb
);
create index split_history_group_idx on public.split_history(group_id,id desc);
alter table public.split_history enable row level security;
revoke all on public.split_history from public, anon, authenticated;
grant select on public.split_history to authenticated;
create policy membership on public.split_history for select to authenticated
  using (group_id in (select split_dog_private.my_group_ids()));

-- Take the old allocation before save_group_expense replaces the shares.
create function split_dog_private.expense_snapshot(e public.expenses)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('description',e.description,'amount',e.amount_paise,
    'day',e.spent_on,'method',e.split_method,'payer',m.display_name,
    'shares',(select jsonb_agg(jsonb_build_object('name',p.display_name,'amount',s.amount_paise) order by p.id)
      from public.expense_shares s join public.group_members p on p.group_id=s.group_id and p.id=s.member_id
      where s.group_id=e.group_id and s.expense_id=e.id))
  from public.group_members m where m.group_id=e.group_id and m.id=e.payer_id
$$;

create function split_dog_private.log_expense() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  item public.expenses;
  label text;
begin
  item := coalesce(new,old);
  select display_name into label from public.group_members
    where group_id=item.group_id and user_id=auth.uid();
  if label is not null then
    insert into public.split_history(group_id,expense_id,actor,action,previous,current_entry)
    values(item.group_id,item.id,label,
      case tg_op when 'INSERT' then 'added' when 'UPDATE' then 'edited' else 'deleted' end,
      case when tg_op <> 'INSERT' then split_dog_private.expense_snapshot(old) end,
      case when tg_op <> 'DELETE' then split_dog_private.expense_snapshot(new) end);
  end if;
  return item;
end;
$$;

-- Ignore duplicate insert retries and timestamp-only import updates.
create trigger expense_added after insert on public.expenses
  for each row execute function split_dog_private.log_expense();
create trigger expense_changed before update of description,amount_paise,payer_id,spent_on,split_method
  or delete on public.expenses for each row execute function split_dog_private.log_expense();

create function split_dog_private.finish_snapshot() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  update public.split_history h set current_entry=split_dog_private.expense_snapshot(e)
    from public.expenses e where h.id=new.id and e.group_id=new.group_id and e.id=new.expense_id;
  return null;
end;
$$;
create constraint trigger finish_snapshot after insert on public.split_history
  deferrable initially deferred for each row when (new.action <> 'deleted')
  execute function split_dog_private.finish_snapshot();

create function public.delete_group_expense(p_group uuid,p_id uuid,p_version timestamptz)
returns void language plpgsql security definer set search_path='' as $$
begin
  delete from public.expenses where group_id=p_group and id=p_id and updated_at=p_version
    and group_id in (select split_dog_private.my_group_ids());
  if not found then raise exception 'Expense unavailable or changed. Refresh and try again.'; end if;
end;
$$;
revoke all on function public.delete_group_expense(uuid,uuid,timestamptz) from public,anon;
grant execute on function public.delete_group_expense(uuid,uuid,timestamptz) to authenticated;
commit;
