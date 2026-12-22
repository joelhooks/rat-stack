create table tarpit_hit (
  id text primary key not null,
  day integer not null,
  at integer not null,
  decoy text not null,
  stage text not null check (stage in ('observe', 'decoys', 'game')),
  outcome text not null,
  visitor text,
  visitor_salt text not null check (visitor_salt in ('random-daily', 'key-derived')),
  address_trust text not null check (address_trust in ('trusted', 'untrusted')),
  planted_kind text,
  planted_nonce integer,
  returned text not null check (json_valid(returned))
) strict;

create index tarpit_hit_at on tarpit_hit (at);

create table tarpit_day (
  day integer primary key not null,
  hits integer not null check (hits > 0),
  alarmed_at integer
) strict;
