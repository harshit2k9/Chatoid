create extension if not exists pgcrypto;
create table if not exists public.profiles(id uuid primary key references auth.users(id) on delete cascade,display_name text not null check(char_length(display_name) between 1 and 40),about text not null default '',created_at timestamptz default now());
create table if not exists public.conversations(id uuid primary key default gen_random_uuid(),type text not null default 'direct' check(type in ('direct','group')),title text,created_by uuid not null references public.profiles(id),created_at timestamptz default now(),updated_at timestamptz default now());
create table if not exists public.conversation_members(conversation_id uuid references public.conversations(id) on delete cascade,user_id uuid references public.profiles(id) on delete cascade,joined_at timestamptz default now(),last_read_at timestamptz,role text default 'member',primary key(conversation_id,user_id));
create table if not exists public.messages(id uuid primary key default gen_random_uuid(),conversation_id uuid not null references public.conversations(id) on delete cascade,sender_id uuid not null references public.profiles(id),body text check(body is null or char_length(body)<=10000),created_at timestamptz default now(),check(body is not null and length(trim(body))>0));
create index if not exists messages_room_time on public.messages(conversation_id,created_at);
create or replace function public.is_conversation_member(cid uuid) returns boolean language sql stable security definer set search_path=public as $$ select exists(select 1 from public.conversation_members where conversation_id=cid and user_id=auth.uid()) $$;
create or replace function public.make_profile() returns trigger language plpgsql security definer set search_path=public as $$ begin insert into public.profiles(id,display_name) values(new.id,coalesce(nullif(new.raw_user_meta_data->>'display_name',''),split_part(new.email,'@',1),'Chatoid')); return new; end $$;
drop trigger if exists chatoid_new_profile on auth.users;
create trigger chatoid_new_profile after insert on auth.users for each row execute function public.make_profile();
create or replace function public.find_or_create_direct_conversation(other_user_id uuid) returns uuid language plpgsql security definer set search_path=public as $$
declare found_id uuid; new_id uuid; me uuid:=auth.uid();
begin
if me is null or other_user_id is null or me=other_user_id then raise exception 'Invalid participants'; end if;
select c.id into found_id from public.conversations c where c.type='direct'
and exists(select 1 from public.conversation_members m where m.conversation_id=c.id and m.user_id=me)
and exists(select 1 from public.conversation_members m where m.conversation_id=c.id and m.user_id=other_user_id)
and (select count(*) from public.conversation_members m where m.conversation_id=c.id)=2 limit 1;
if found_id is not null then return found_id; end if;
insert into public.conversations(type,created_by) values('direct',me) returning id into new_id;
insert into public.conversation_members(conversation_id,user_id,role) values(new_id,me,'owner'),(new_id,other_user_id,'member');return new_id;
end $$;
revoke all on function public.find_or_create_direct_conversation(uuid) from public;
grant execute on function public.find_or_create_direct_conversation(uuid) to authenticated;
alter table public.profiles enable row level security;alter table public.conversations enable row level security;alter table public.conversation_members enable row level security;alter table public.messages enable row level security;
drop policy if exists "profiles readable by authenticated" on public.profiles;create policy "profiles readable by authenticated" on public.profiles for select to authenticated using(true);
drop policy if exists "own profile update" on public.profiles;create policy "own profile update" on public.profiles for update to authenticated using(id=auth.uid()) with check(id=auth.uid());
drop policy if exists "member conversation read" on public.conversations;create policy "member conversation read" on public.conversations for select to authenticated using(public.is_conversation_member(id));
drop policy if exists "member list read" on public.conversation_members;create policy "member list read" on public.conversation_members for select to authenticated using(public.is_conversation_member(conversation_id));
drop policy if exists "members read messages" on public.messages;create policy "members read messages" on public.messages for select to authenticated using(public.is_conversation_member(conversation_id));
drop policy if exists "members send own messages" on public.messages;create policy "members send own messages" on public.messages for insert to authenticated with check(sender_id=auth.uid() and public.is_conversation_member(conversation_id));
do $$ begin alter publication supabase_realtime add table public.messages;exception when duplicate_object then null;when undefined_object then null;end $$;