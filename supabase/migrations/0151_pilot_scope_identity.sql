-- 0151_pilot_scope_identity.sql
--
-- Candidate-only M1 scope and approved package identity for V1-read.
-- Candidate authority derives exclusively from pilot_actor_grants. In
-- particular, legacy restaurants/memberships and their helper functions confer
-- no access to any object created here.
--
-- Authenticated clients are read-only. Service-role DML below exists only for
-- controlled candidate provisioning; service_role bypasses RLS and is never an
-- authorization boundary. Both V1 projections are SECURITY INVOKER views, so
-- their joins retain the caller's RLS restrictions. The ordinary projection has
-- no cost column at all.

create table public.pilot_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 200),
  created_at timestamptz not null default now()
);

create table public.pilot_businesses (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.pilot_groups(id) on delete restrict,
  name text not null check (char_length(btrim(name)) between 1 and 200),
  created_at timestamptz not null default now(),
  unique (id, group_id)
);

create unique index pilot_businesses_group_name_idx
  on public.pilot_businesses (group_id, lower(btrim(name)));

create table public.pilot_venues (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.pilot_businesses(id) on delete restrict,
  name text not null check (char_length(btrim(name)) between 1 and 200),
  created_at timestamptz not null default now(),
  unique (id, business_id)
);

create unique index pilot_venues_business_name_idx
  on public.pilot_venues (business_id, lower(btrim(name)));

create table public.pilot_actor_grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  business_id uuid not null,
  venue_id uuid not null,
  role text not null check (role in ('owner', 'staff')),
  can_view_catalog boolean not null default true,
  view_cost boolean not null default false,
  granted_at timestamptz not null default now(),
  granted_by uuid not null references auth.users(id),
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id),
  constraint pilot_actor_grants_venue_business_fk
    foreign key (venue_id, business_id)
    references public.pilot_venues(id, business_id)
    on delete restrict,
  constraint pilot_actor_grants_revocation_pair_ck
    check ((revoked_at is null) = (revoked_by is null)),
  constraint pilot_actor_grants_revocation_time_ck
    check (revoked_at is null or revoked_at >= granted_at)
);

-- S assigns one fixed business/venue context per actor. Multiple concurrent
-- contexts require a later reviewed contract and cannot be unioned implicitly.
create unique index pilot_actor_grants_active_idx
  on public.pilot_actor_grants (user_id)
  where revoked_at is null;

create index pilot_actor_grants_lookup_idx
  on public.pilot_actor_grants (user_id, business_id, venue_id)
  where revoked_at is null;

-- Stable source keys keep an approval bound to a reviewed identity record. Name
-- similarity is never an identity decision in the supervised pilot.
create table public.pilot_producers (
  id uuid primary key default gen_random_uuid(),
  canonical_key text not null unique
    check (canonical_key = btrim(canonical_key) and char_length(canonical_key) between 1 and 200),
  source_system text not null
    check (source_system = btrim(source_system) and char_length(source_system) between 1 and 100),
  source_id text not null
    check (source_id = btrim(source_id) and char_length(source_id) between 1 and 200),
  name text not null check (char_length(btrim(name)) between 1 and 200),
  country_code text check (country_code ~ '^[A-Z]{2}$'),
  created_at timestamptz not null default now(),
  unique (source_system, source_id)
);

create table public.pilot_wines (
  id uuid primary key default gen_random_uuid(),
  producer_id uuid not null references public.pilot_producers(id) on delete restrict,
  canonical_key text not null unique
    check (canonical_key = btrim(canonical_key) and char_length(canonical_key) between 1 and 200),
  source_system text not null
    check (source_system = btrim(source_system) and char_length(source_system) between 1 and 100),
  source_id text not null
    check (source_id = btrim(source_id) and char_length(source_id) between 1 and 200),
  name text not null check (char_length(btrim(name)) between 1 and 200),
  created_at timestamptz not null default now(),
  unique (source_system, source_id)
);

create index pilot_wines_producer_idx on public.pilot_wines (producer_id);

-- Unknown and non-vintage are explicit, different identities. NULL vintage_year
-- is meaningful only together with vintage_kind and never means NV by itself.
create table public.pilot_releases (
  id uuid primary key default gen_random_uuid(),
  wine_id uuid not null references public.pilot_wines(id) on delete restrict,
  canonical_key text not null unique
    check (canonical_key = btrim(canonical_key) and char_length(canonical_key) between 1 and 200),
  source_system text not null
    check (source_system = btrim(source_system) and char_length(source_system) between 1 and 100),
  source_id text not null
    check (source_id = btrim(source_id) and char_length(source_id) between 1 and 200),
  vintage_kind text not null check (vintage_kind in ('unknown', 'non_vintage', 'year')),
  vintage_year smallint,
  created_at timestamptz not null default now(),
  constraint pilot_releases_vintage_ck check (
    (vintage_kind = 'year' and vintage_year is not null and vintage_year between 1800 and 2200)
    or (vintage_kind in ('unknown', 'non_vintage') and vintage_year is null)
  ),
  unique (source_system, source_id)
);

create unique index pilot_releases_identity_idx
  on public.pilot_releases (wine_id, vintage_kind, coalesce(vintage_year, -1));

create index pilot_releases_wine_idx on public.pilot_releases (wine_id);

create table public.pilot_packages (
  id uuid primary key default gen_random_uuid(),
  release_id uuid not null references public.pilot_releases(id) on delete restrict,
  canonical_key text not null unique
    check (canonical_key = btrim(canonical_key) and char_length(canonical_key) between 1 and 200),
  source_system text not null
    check (source_system = btrim(source_system) and char_length(source_system) between 1 and 100),
  source_id text not null
    check (source_id = btrim(source_id) and char_length(source_id) between 1 and 200),
  package_kind text not null default 'bottle'
    check (package_kind in ('bottle', 'can', 'bag_in_box', 'keg')),
  volume_ml integer not null check (volume_ml between 50 and 30000),
  created_at timestamptz not null default now(),
  unique (source_system, source_id),
  unique (release_id, package_kind, volume_ml)
);

create index pilot_packages_release_idx on public.pilot_packages (release_id);

create table public.pilot_catalog_approvals (
  id uuid primary key default gen_random_uuid(),
  package_id uuid not null references public.pilot_packages(id) on delete restrict,
  business_id uuid not null,
  venue_id uuid not null,
  source_system text not null check (char_length(btrim(source_system)) between 1 and 100),
  source_ref text not null check (char_length(btrim(source_ref)) between 1 and 400),
  approved_at timestamptz not null default now(),
  approved_by uuid not null references auth.users(id),
  effective_from date not null default current_date,
  effective_to date,
  withdrawn_at timestamptz,
  withdrawn_by uuid references auth.users(id),
  constraint pilot_catalog_approvals_venue_business_fk
    foreign key (venue_id, business_id)
    references public.pilot_venues(id, business_id)
    on delete restrict,
  constraint pilot_catalog_approvals_window_ck
    check (effective_to is null or effective_to >= effective_from),
  constraint pilot_catalog_approvals_withdrawal_pair_ck
    check ((withdrawn_at is null) = (withdrawn_by is null)),
  constraint pilot_catalog_approvals_withdrawal_time_ck
    check (withdrawn_at is null or withdrawn_at >= approved_at)
);

create unique index pilot_catalog_approvals_active_idx
  on public.pilot_catalog_approvals (package_id, venue_id)
  where withdrawn_at is null;

create index pilot_catalog_approvals_scope_idx
  on public.pilot_catalog_approvals (business_id, venue_id)
  where withdrawn_at is null;

create table public.pilot_approval_costs (
  approval_id uuid primary key
    references public.pilot_catalog_approvals(id) on delete cascade,
  cost_minor bigint not null check (cost_minor >= 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  cost_basis text not null default 'per_package'
    check (cost_basis = 'per_package'),
  effective_at date not null default current_date,
  recorded_at timestamptz not null default now(),
  recorded_by uuid not null references auth.users(id)
);

alter table public.pilot_groups enable row level security;
alter table public.pilot_businesses enable row level security;
alter table public.pilot_venues enable row level security;
alter table public.pilot_actor_grants enable row level security;
alter table public.pilot_producers enable row level security;
alter table public.pilot_wines enable row level security;
alter table public.pilot_releases enable row level security;
alter table public.pilot_packages enable row level security;
alter table public.pilot_catalog_approvals enable row level security;
alter table public.pilot_approval_costs enable row level security;

create policy pilot_actor_grants_select_self
  on public.pilot_actor_grants for select to authenticated
  using (user_id = (select auth.uid()));

create policy pilot_venues_select_granted
  on public.pilot_venues for select to authenticated
  using (exists (
    select 1 from public.pilot_actor_grants g
    where g.user_id = (select auth.uid())
      and g.revoked_at is null
      and g.venue_id = pilot_venues.id
  ));

create policy pilot_businesses_select_granted
  on public.pilot_businesses for select to authenticated
  using (exists (
    select 1 from public.pilot_actor_grants g
    where g.user_id = (select auth.uid())
      and g.revoked_at is null
      and g.business_id = pilot_businesses.id
  ));

create policy pilot_groups_select_granted
  on public.pilot_groups for select to authenticated
  using (exists (
    select 1
    from public.pilot_actor_grants g
    join public.pilot_businesses b on b.id = g.business_id
    where g.user_id = (select auth.uid())
      and g.revoked_at is null
      and b.group_id = pilot_groups.id
  ));

create policy pilot_catalog_approvals_select_granted
  on public.pilot_catalog_approvals for select to authenticated
  using (
    withdrawn_at is null
    and effective_from <= current_date
    and (effective_to is null or effective_to >= current_date)
    and exists (
      select 1 from public.pilot_actor_grants g
      where g.user_id = (select auth.uid())
        and g.revoked_at is null
        and g.can_view_catalog
        and g.business_id = pilot_catalog_approvals.business_id
        and g.venue_id = pilot_catalog_approvals.venue_id
    )
  );

create policy pilot_approval_costs_select_cost_granted
  on public.pilot_approval_costs for select to authenticated
  using (exists (
    select 1
    from public.pilot_catalog_approvals a
    join public.pilot_actor_grants g
      on g.business_id = a.business_id and g.venue_id = a.venue_id
    where a.id = pilot_approval_costs.approval_id
      and a.withdrawn_at is null
      and a.effective_from <= current_date
      and (a.effective_to is null or a.effective_to >= current_date)
      and g.user_id = (select auth.uid())
      and g.revoked_at is null
      and g.can_view_catalog
      and g.view_cost
      and pilot_approval_costs.effective_at <= current_date
  ));

create policy pilot_packages_select_approved
  on public.pilot_packages for select to authenticated
  using (exists (
    select 1
    from public.pilot_catalog_approvals a
    join public.pilot_actor_grants g
      on g.business_id = a.business_id and g.venue_id = a.venue_id
    where a.package_id = pilot_packages.id
      and a.withdrawn_at is null
      and a.effective_from <= current_date
      and (a.effective_to is null or a.effective_to >= current_date)
      and g.user_id = (select auth.uid())
      and g.revoked_at is null
      and g.can_view_catalog
  ));

create policy pilot_releases_select_approved
  on public.pilot_releases for select to authenticated
  using (exists (
    select 1
    from public.pilot_packages p
    join public.pilot_catalog_approvals a on a.package_id = p.id
    join public.pilot_actor_grants g
      on g.business_id = a.business_id and g.venue_id = a.venue_id
    where p.release_id = pilot_releases.id
      and a.withdrawn_at is null
      and a.effective_from <= current_date
      and (a.effective_to is null or a.effective_to >= current_date)
      and g.user_id = (select auth.uid())
      and g.revoked_at is null
      and g.can_view_catalog
  ));

create policy pilot_wines_select_approved
  on public.pilot_wines for select to authenticated
  using (exists (
    select 1
    from public.pilot_releases r
    join public.pilot_packages p on p.release_id = r.id
    join public.pilot_catalog_approvals a on a.package_id = p.id
    join public.pilot_actor_grants g
      on g.business_id = a.business_id and g.venue_id = a.venue_id
    where r.wine_id = pilot_wines.id
      and a.withdrawn_at is null
      and a.effective_from <= current_date
      and (a.effective_to is null or a.effective_to >= current_date)
      and g.user_id = (select auth.uid())
      and g.revoked_at is null
      and g.can_view_catalog
  ));

create policy pilot_producers_select_approved
  on public.pilot_producers for select to authenticated
  using (exists (
    select 1
    from public.pilot_wines w
    join public.pilot_releases r on r.wine_id = w.id
    join public.pilot_packages p on p.release_id = r.id
    join public.pilot_catalog_approvals a on a.package_id = p.id
    join public.pilot_actor_grants g
      on g.business_id = a.business_id and g.venue_id = a.venue_id
    where w.producer_id = pilot_producers.id
      and a.withdrawn_at is null
      and a.effective_from <= current_date
      and (a.effective_to is null or a.effective_to >= current_date)
      and g.user_id = (select auth.uid())
      and g.revoked_at is null
      and g.can_view_catalog
  ));

create view public.pilot_v1_approved_catalog
  with (security_invoker = true, security_barrier = true) as
select
  a.id as approval_id,
  a.business_id,
  b.name as business_name,
  a.venue_id,
  v.name as venue_name,
  p.id as package_id,
  p.canonical_key as package_canonical_key,
  p.source_system as package_source_system,
  p.source_id as package_source_id,
  p.package_kind,
  p.volume_ml,
  r.id as release_id,
  r.canonical_key as release_canonical_key,
  r.source_system as release_source_system,
  r.source_id as release_source_id,
  r.vintage_kind,
  r.vintage_year,
  w.id as wine_id,
  w.canonical_key as wine_canonical_key,
  w.source_system as wine_source_system,
  w.source_id as wine_source_id,
  w.name as wine_name,
  pr.id as producer_id,
  pr.canonical_key as producer_canonical_key,
  pr.source_system as producer_source_system,
  pr.source_id as producer_source_id,
  pr.name as producer_name,
  pr.country_code,
  a.source_system as approval_source_system,
  a.source_ref,
  a.approved_at,
  a.effective_from,
  a.effective_to
from public.pilot_catalog_approvals a
join public.pilot_businesses b on b.id = a.business_id
join public.pilot_venues v on v.id = a.venue_id
join public.pilot_packages p on p.id = a.package_id
join public.pilot_releases r on r.id = p.release_id
join public.pilot_wines w on w.id = r.wine_id
join public.pilot_producers pr on pr.id = w.producer_id
where a.withdrawn_at is null
  and a.effective_from <= current_date
  and (a.effective_to is null or a.effective_to >= current_date);

create view public.pilot_v1_approved_catalog_cost
  with (security_invoker = true, security_barrier = true) as
select
  c.approval_id,
  a.business_id,
  a.venue_id,
  a.package_id,
  c.cost_minor,
  c.currency,
  c.cost_basis,
  c.effective_at
from public.pilot_approval_costs c
join public.pilot_catalog_approvals a on a.id = c.approval_id
where a.withdrawn_at is null
  and a.effective_from <= current_date
  and (a.effective_to is null or a.effective_to >= current_date)
  and c.effective_at <= current_date;

revoke all on
  public.pilot_groups,
  public.pilot_businesses,
  public.pilot_venues,
  public.pilot_actor_grants,
  public.pilot_producers,
  public.pilot_wines,
  public.pilot_releases,
  public.pilot_packages,
  public.pilot_catalog_approvals,
  public.pilot_approval_costs,
  public.pilot_v1_approved_catalog,
  public.pilot_v1_approved_catalog_cost
from public, anon, authenticated;

grant select on
  public.pilot_groups,
  public.pilot_businesses,
  public.pilot_venues,
  public.pilot_actor_grants,
  public.pilot_producers,
  public.pilot_wines,
  public.pilot_releases,
  public.pilot_packages,
  public.pilot_catalog_approvals,
  public.pilot_approval_costs,
  public.pilot_v1_approved_catalog,
  public.pilot_v1_approved_catalog_cost
to authenticated;

grant select, insert, update, delete on
  public.pilot_groups,
  public.pilot_businesses,
  public.pilot_venues,
  public.pilot_actor_grants,
  public.pilot_producers,
  public.pilot_wines,
  public.pilot_releases,
  public.pilot_packages,
  public.pilot_catalog_approvals,
  public.pilot_approval_costs
to service_role;

grant select on
  public.pilot_v1_approved_catalog,
  public.pilot_v1_approved_catalog_cost
to service_role;

comment on table public.pilot_actor_grants is
  'Sole candidate authority source. Legacy restaurant memberships confer no pilot access. A grant is exact to one business and venue; role never implies can_view_catalog or view_cost.';

comment on table public.pilot_releases is
  'Approved release identity. Consumers must interpret vintage_kind first: unknown and non_vintage both use a null vintage_year but are different identities.';

comment on column public.pilot_producers.canonical_key is
  'Reviewed cross-source key for the canonical producer row. source_system/source_id identify the single approved M1 catalog record; other source inputs must reuse this row or remain unsupported. Alias ingestion and ambiguity tooling are outside S.';

comment on view public.pilot_v1_approved_catalog is
  'V1 read-only approved package projection for the current JWT actor. SECURITY INVOKER preserves RLS and the view structurally contains no cost field.';

comment on view public.pilot_v1_approved_catalog_cost is
  'V1 cost overlay. Rows require the same active exact-venue grant to carry both can_view_catalog and view_cost.';
