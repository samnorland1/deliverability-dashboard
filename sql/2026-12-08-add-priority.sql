-- Priority clients (higher plans). Starred on the dashboard; shown first and focused on by Ask AI.

alter table clients
  add column if not exists priority boolean not null default false;
