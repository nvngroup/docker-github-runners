import postgres from "postgres";

const g = globalThis as unknown as { __panelSql?: postgres.Sql };

/** Conexão única por processo (sobrevive ao hot reload do `next dev`). */
export function db(): postgres.Sql {
  if (!g.__panelSql) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL não configurada");
    g.__panelSql = postgres(url, { max: 10, onnotice: () => {} });
  }
  return g.__panelSql;
}

/** Migrations em ordem; cada uma roda uma vez, dentro de uma transação, sob advisory lock. */
const MIGRATIONS: string[] = [
  /* 1 */ `
  create extension if not exists pgcrypto;

  create table tenants (
    id uuid primary key default gen_random_uuid(),
    name text not null,
    slug text not null unique,
    max_runners int not null default 3 check (max_runners >= 0),
    max_instances int not null default 5 check (max_instances >= 0),
    instance_cpus numeric(4,1) not null default 2 check (instance_cpus > 0),
    instance_memory_mb int not null default 4096 check (instance_memory_mb >= 256),
    disabled boolean not null default false,
    created_at timestamptz not null default now()
  );

  create table users (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid references tenants(id) on delete cascade,
    email text not null,
    name text not null,
    password_hash text not null,
    role text not null check (role in ('platform_admin','owner','operator','viewer')),
    disabled boolean not null default false,
    created_at timestamptz not null default now(),
    constraint users_tenant_matches_role check ((role = 'platform_admin') = (tenant_id is null))
  );
  create unique index users_email_key on users (lower(email));

  create table sessions (
    token_hash text primary key,
    user_id uuid not null references users(id) on delete cascade,
    expires_at timestamptz not null,
    created_at timestamptz not null default now()
  );
  create index sessions_user_idx on sessions (user_id);

  -- kind 'invite': cria usuário novo no tenant; 'reset': define nova senha de um usuário existente
  create table invites (
    id uuid primary key default gen_random_uuid(),
    kind text not null check (kind in ('invite','reset')),
    tenant_id uuid not null references tenants(id) on delete cascade,
    user_id uuid references users(id) on delete cascade,
    email text not null,
    role text check (role in ('owner','operator','viewer')),
    token_hash text not null unique,
    expires_at timestamptz not null,
    accepted_at timestamptz,
    created_by uuid references users(id) on delete set null,
    created_at timestamptz not null default now()
  );

  create table runners (
    id uuid primary key default gen_random_uuid(),
    tenant_id uuid not null references tenants(id) on delete cascade,
    name text not null,
    config jsonb not null,
    token_enc text not null,
    scale int not null default 1 check (scale between 1 and 5),
    created_by uuid references users(id) on delete set null,
    created_at timestamptz not null default now(),
    unique (tenant_id, name)
  );

  create table audit_log (
    id bigserial primary key,
    at timestamptz not null default now(),
    tenant_id uuid references tenants(id) on delete set null,
    user_id uuid references users(id) on delete set null,
    user_email text,
    action text not null,
    target text
  );
  create index audit_log_tenant_idx on audit_log (tenant_id, at desc);
  `,
  /* 2 */ `
  alter table runners drop constraint if exists runners_scale_check;
  alter table runners add constraint runners_scale_check check (scale between 1 and 10);
  `,
];

export async function migrate() {
  const sql = db();
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(727274)`;
    await tx`create table if not exists schema_migrations (version int primary key, applied_at timestamptz not null default now())`;
    const [{ max }] = await tx`select coalesce(max(version), 0) as max from schema_migrations`;
    for (let v = Number(max) + 1; v <= MIGRATIONS.length; v++) {
      await tx.unsafe(MIGRATIONS[v - 1]);
      await tx`insert into schema_migrations (version) values (${v})`;
    }
  });
}
