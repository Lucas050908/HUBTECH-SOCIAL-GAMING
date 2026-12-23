-- Hvem må lægge billeder op. Indsæt din egen mail med små bogstaver:
--   insert into public.ejere (mail) values ('dig@eksempel.dk');
create table public.ejere (mail text primary key check (mail = lower(mail)));
alter table public.ejere enable row level security;          -- ingen regler: ingen kan læse eller ændre den udefra

create function public.er_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  -- kun login via mailen (kode eller link) tæller, så en konto oprettet med adgangskode på ejerens mail ikke giver adgang
  select exists (select 1 from jsonb_array_elements(coalesce((select auth.jwt()) -> 'amr', '[]'::jsonb)) a
                 where a ->> 'method' in ('otp', 'magiclink'))
     and exists (select 1 from public.ejere e
                 join auth.users u on lower(u.email) = e.mail
                 where u.id = (select auth.uid()) and u.email_confirmed_at is not null)
$$;

create table public.malerier (
  id uuid primary key default gen_random_uuid(),
  t text not null check (char_length(t) between 1 and 80),
  b int not null check (b between 5 and 400),
  h int not null check (h between 5 and 400),
  pris int not null check (pris between 0 and 1000000),
  f text not null check (f in ('eg','sort','hvid')),
  tek text not null check (char_length(tek) <= 60),
  emne text not null check (char_length(emne) <= 30),
  alt text not null check (char_length(alt) <= 160),
  billede text not null check (billede ~ '^[0-9a-f-]{36}\.jpg$'),
  solgt boolean not null default false,
  tid timestamptz not null default now(),
  udsendt timestamptz
);
create table public.indstillinger (id int primary key check (id = 1), eksempler boolean not null default true);
insert into public.indstillinger values (1, true);

alter table public.malerier enable row level security;
alter table public.indstillinger enable row level security;
create policy "alle ser malerier" on public.malerier for select using (true);
create policy "ejer opretter" on public.malerier for insert to authenticated with check ((select public.er_admin()));
create policy "ejer retter" on public.malerier for update to authenticated using ((select public.er_admin())) with check ((select public.er_admin()));
create policy "ejer sletter" on public.malerier for delete to authenticated using ((select public.er_admin()));
create policy "alle ser indstillinger" on public.indstillinger for select using (true);
create policy "ejer aendrer indstillinger" on public.indstillinger for all to authenticated using ((select public.er_admin())) with check ((select public.er_admin()));

-- Nyhedsmails: en række findes kun, når personen selv har sagt ja
create table public.tilmeldte (
  bruger uuid primary key references auth.users on delete cascade,
  siden timestamptz not null default now(),                  -- tidspunkt for samtykke
  afmeld uuid not null unique default gen_random_uuid()
);
alter table public.tilmeldte enable row level security;      -- læses kun gennem funktionerne herunder

create function public.faar_nyheder() returns boolean
language sql stable security definer set search_path = '' as
$$ select exists (select 1 from public.tilmeldte where bruger = (select auth.uid())) $$;

create function public.saet_nyheder(til boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'ikke logget ind'; end if;
  if til then insert into public.tilmeldte (bruger) values (auth.uid()) on conflict do nothing;
  else delete from public.tilmeldte where bruger = auth.uid(); end if;
end $$;

create function public.modtagere() returns table (mail text, afmeld uuid)
language sql stable security definer set search_path = '' as $$
  select u.email::text, t.afmeld from public.tilmeldte t join auth.users u on u.id = t.bruger
  where u.email_confirmed_at is not null order by t.siden, t.bruger
$$;

revoke execute on function public.modtagere() from public, anon, authenticated;
revoke execute on function public.saet_nyheder(boolean), public.faar_nyheder() from public, anon;
grant execute on function public.modtagere() to service_role;
grant execute on function public.saet_nyheder(boolean), public.faar_nyheder() to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('malerier', 'malerier', true, 10485760, array['image/jpeg']);
create policy "ejer lægger billeder op" on storage.objects for insert to authenticated with check (bucket_id = 'malerier' and (select public.er_admin()));
create policy "ejer ser billedfiler" on storage.objects for select to authenticated using (bucket_id = 'malerier' and (select public.er_admin()));
create policy "ejer sletter billeder" on storage.objects for delete to authenticated using (bucket_id = 'malerier' and (select public.er_admin()));
