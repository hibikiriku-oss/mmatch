create table if not exists public.map_geocode_cache (
  address_hash text primary key
    check (address_hash ~ '^[a-f0-9]{64}$'),
  latitude double precision not null
    check (latitude >= -90 and latitude <= 90),
  longitude double precision not null
    check (longitude >= -180 and longitude <= 180),
  created_at timestamptz not null default now()
);

alter table public.map_geocode_cache enable row level security;

revoke all on table public.map_geocode_cache from public, anon, authenticated;
grant all on table public.map_geocode_cache to service_role;

comment on table public.map_geocode_cache is
  'Shared cache of Google Geocoding coordinates keyed by a SHA-256 hash of normalized address text. Accessed only by authenticated server routes using service_role.';
