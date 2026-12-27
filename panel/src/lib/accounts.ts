import { assertTenantCapacity, withCapacityLock } from "./capacity";
import { destroyUserSessions, type SessionUser } from "./auth";
import { INVITE_TTL_S } from "./constants";
import { hashPassword, randomToken, sha256, verifyPassword } from "./crypto";
import { db, migrate } from "./db";
import { HttpError } from "./errors";
import { destroyTenantRunners, stopTenantRunners } from "./runners";
import type { InviteView, TenantRole, TenantView, UserView } from "./schema";

/* ------------------------------ auditoria ------------------------------ */

/** Registra quem fez o quê. Nunca derruba a operação principal. */
export async function audit(actor: SessionUser | null, action: string, target?: string, tenantId?: string | null) {
  try {
    await db()`insert into audit_log (tenant_id, user_id, user_email, action, target)
               values (${tenantId ?? actor?.tenantId ?? null}, ${actor?.id ?? null}, ${actor?.email ?? null}, ${action}, ${target ?? null})`;
  } catch (err) {
    console.error("audit falhou", err);
  }
}

/** Atividade do tenant, sem as ações do admin da plataforma (ex.: criar o tenant, convidar o owner). */
export async function listAudit(tenantId: string, limit = 50) {
  const rows = await db()`select a.at, a.user_email, a.action, a.target from audit_log a
                          left join users u on u.id = a.user_id
                          where a.tenant_id = ${tenantId}
                            and coalesce(u.role, '') <> 'platform_admin'
                          order by a.at desc limit ${limit}`;
  return rows.map((r) => ({
    at: (r.at as Date).toISOString(),
    user: r.user_email as string | null,
    action: r.action as string,
    target: r.target as string | null,
  }));
}

/* ------------------------------ tenants ------------------------------ */

const tenantSelect = (where?: string) => `
  select t.*,
    (select count(*)::int from runners r where r.tenant_id = t.id) as runner_count,
    (select coalesce(sum(r.scale), 0)::int from runners r where r.tenant_id = t.id) as instance_count,
    (select count(*)::int from users u where u.tenant_id = t.id) as user_count
  from tenants t ${where ?? ""} order by t.name`;

function toTenant(r: Record<string, unknown>): TenantView {
  return {
    id: r.id as string,
    name: r.name as string,
    slug: r.slug as string,
    maxRunners: r.max_runners as number,
    maxInstances: r.max_instances as number,
    instanceCpus: Number(r.instance_cpus),
    instanceMemoryMb: r.instance_memory_mb as number,
    disabled: r.disabled as boolean,
    createdAt: (r.created_at as Date).toISOString(),
    runnerCount: r.runner_count as number,
    instanceCount: r.instance_count as number,
    userCount: r.user_count as number,
  };
}

export async function listTenants(): Promise<TenantView[]> {
  return (await db().unsafe(tenantSelect())).map(toTenant);
}

async function getTenantView(id: string): Promise<TenantView> {
  const [r] = await db().unsafe(tenantSelect("where t.id = $1"), [id]);
  if (!r) throw new HttpError(404, "Tenant não encontrado");
  return toTenant(r);
}

export async function createTenant(
  actor: SessionUser,
  input: {
    name: string;
    slug: string;
    ownerEmail?: string;
    maxRunners: number;
    maxInstances: number;
    instanceCpus: number;
    instanceMemoryMb: number;
  },
): Promise<{ tenant: TenantView; inviteToken?: string }> {
  const sql = db();
  let id: string;
  try {
    [{ id }] = await sql`
      insert into tenants (name, slug, max_runners, max_instances, instance_cpus, instance_memory_mb)
      values (${input.name}, ${input.slug}, ${input.maxRunners}, ${input.maxInstances}, ${input.instanceCpus}, ${input.instanceMemoryMb})
      returning id`;
  } catch (err) {
    if ((err as { code?: string }).code === "23505")
      throw new HttpError(409, "Já existe um tenant com esse identificador", { slug: "Identificador já usado" });
    throw err;
  }
  await audit(actor, "tenant.create", input.slug, id);
  const inviteToken = input.ownerEmail ? await createInvite(actor, id, input.ownerEmail, "owner") : undefined;
  return { tenant: await getTenantView(id), inviteToken };
}

export async function updateTenant(
  actor: SessionUser,
  id: string,
  patch: Partial<{
    name: string;
    maxRunners: number;
    maxInstances: number;
    instanceCpus: number;
    instanceMemoryMb: number;
    disabled: boolean;
  }>,
): Promise<TenantView> {
  const before = await getTenantView(id);
  const cols = {
    name: patch.name,
    max_runners: patch.maxRunners,
    max_instances: patch.maxInstances,
    instance_cpus: patch.instanceCpus,
    instance_memory_mb: patch.instanceMemoryMb,
    disabled: patch.disabled,
  };
  const set = Object.fromEntries(Object.entries(cols).filter(([, v]) => v !== undefined));
  const sql = db();
  await withCapacityLock(async () => {
    await assertTenantCapacity(id, {
      ...(patch.instanceCpus !== undefined ? { instanceCpus: patch.instanceCpus } : {}),
      ...(patch.instanceMemoryMb !== undefined ? { instanceMemoryMb: patch.instanceMemoryMb } : {}),
    });
    await sql`update tenants set ${sql(set)} where id = ${id}`;
  });

  if (patch.disabled === true && !before.disabled) {
    // desativar = derrubar sessões e parar os runners (sem apagar nada)
    await sql`delete from sessions where user_id in (select id from users where tenant_id = ${id})`;
    await stopTenantRunners(id);
  }
  await audit(actor, "tenant.update", before.slug, id);
  return getTenantView(id);
}

export async function deleteTenant(actor: SessionUser, id: string): Promise<void> {
  const t = await getTenantView(id);
  await destroyTenantRunners(id);
  await db()`delete from tenants where id = ${id}`;
  await audit(actor, "tenant.delete", t.slug, null);
}

/* ------------------------------ usuários ------------------------------ */

function toUser(r: Record<string, unknown>): UserView {
  return {
    id: r.id as string,
    email: r.email as string,
    name: r.name as string,
    role: r.role as UserView["role"],
    tenantId: (r.tenant_id as string) ?? null,
    disabled: r.disabled as boolean,
    createdAt: (r.created_at as Date).toISOString(),
  };
}

export async function listUsers(tenantId: string): Promise<UserView[]> {
  const rows = await db()`select id, email, name, role, tenant_id, disabled, created_at
                          from users where tenant_id = ${tenantId} order by lower(name)`;
  return rows.map(toUser);
}

async function targetUser(scopeTenantId: string | null, userId: string) {
  const [u] = await db()`select id, email, role, tenant_id, disabled from users where id = ${userId}`;
  // usuário de outro tenant (ou admin da plataforma) é tratado como inexistente
  if (!u || u.role === "platform_admin" || (scopeTenantId && u.tenant_id !== scopeTenantId))
    throw new HttpError(404, "Usuário não encontrado");
  return u as { id: string; email: string; role: string; tenant_id: string; disabled: boolean };
}

async function assertNotLastOwner(tenantId: string, userId: string) {
  const [{ n }] = await db()`select count(*)::int as n from users
                             where tenant_id = ${tenantId} and role = 'owner' and not disabled and id <> ${userId}`;
  if (n < 1) throw new HttpError(422, "O tenant precisa ter pelo menos um owner ativo");
}

/** scopeTenantId: tenant do owner que age; null para o admin da plataforma (qualquer tenant). */
export async function patchUser(
  actor: SessionUser,
  scopeTenantId: string | null,
  userId: string,
  patch: { role?: TenantRole; disabled?: boolean },
): Promise<UserView> {
  if (userId === actor.id) throw new HttpError(422, "Você não pode alterar a própria conta aqui");
  const u = await targetUser(scopeTenantId, userId);
  const losesOwner = u.role === "owner" && ((patch.role && patch.role !== "owner") || patch.disabled === true);
  if (losesOwner) await assertNotLastOwner(u.tenant_id, u.id);

  const sql = db();
  const set = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  await sql`update users set ${sql(set)} where id = ${u.id}`;
  if (patch.disabled === true || patch.role) await destroyUserSessions(u.id);
  await audit(actor, "user.update", `${u.email} ${JSON.stringify(patch)}`, u.tenant_id);
  const [row] = await sql`select id, email, name, role, tenant_id, disabled, created_at from users where id = ${u.id}`;
  return toUser(row);
}

export async function deleteUser(actor: SessionUser, scopeTenantId: string | null, userId: string): Promise<void> {
  if (userId === actor.id) throw new HttpError(422, "Você não pode remover a própria conta");
  const u = await targetUser(scopeTenantId, userId);
  if (u.role === "owner") await assertNotLastOwner(u.tenant_id, u.id);
  await db()`delete from users where id = ${u.id}`;
  await audit(actor, "user.delete", u.email, u.tenant_id);
}

export async function changePassword(
  user: SessionUser,
  currentPassword: string,
  newPassword: string,
  currentToken: string | undefined,
) {
  const [row] = await db()`select password_hash from users where id = ${user.id}`;
  if (!row || !(await verifyPassword(currentPassword, row.password_hash)))
    throw new HttpError(422, "Senha atual incorreta", { currentPassword: "Senha atual incorreta" });
  await db()`update users set password_hash = ${await hashPassword(newPassword)} where id = ${user.id}`;
  await destroyUserSessions(user.id, currentToken); // derruba as outras sessões
  await audit(user, "user.password");
}

/* ------------------------------ convites e reset ------------------------------ */

async function newToken(
  kind: "invite" | "reset",
  actor: SessionUser,
  tenantId: string,
  email: string,
  role: TenantRole | null,
  userId: string | null,
) {
  const token = randomToken();
  await db()`insert into invites (kind, tenant_id, user_id, email, role, token_hash, expires_at, created_by)
             values (${kind}, ${tenantId}, ${userId}, ${email}, ${role}, ${sha256(token)},
                     now() + make_interval(secs => ${INVITE_TTL_S}), ${actor.id})`;
  return token;
}

/** Devolve o token (mostrado uma única vez; só o hash fica no banco). */
export async function createInvite(actor: SessionUser, tenantId: string, email: string, role: TenantRole) {
  const sql = db();
  const [exists] = await sql`select 1 from users where lower(email) = lower(${email})`;
  if (exists) throw new HttpError(409, "Já existe um usuário com esse e-mail", { email: "E-mail já cadastrado" });
  // um convite pendente por e-mail e tenant
  await sql`delete from invites where tenant_id = ${tenantId} and lower(email) = lower(${email})
            and kind = 'invite' and accepted_at is null`;
  const token = await newToken("invite", actor, tenantId, email, role, null);
  await audit(actor, "invite.create", `${email} (${role})`, tenantId);
  return token;
}

export async function createReset(actor: SessionUser, scopeTenantId: string | null, userId: string) {
  const u = await targetUser(scopeTenantId, userId);
  const token = await newToken("reset", actor, u.tenant_id, u.email, null, u.id);
  await audit(actor, "user.reset-link", u.email, u.tenant_id);
  return token;
}

export async function listInvites(tenantId: string): Promise<InviteView[]> {
  const rows = await db()`select id, kind, email, role, expires_at from invites
                          where tenant_id = ${tenantId} and accepted_at is null and expires_at > now()
                          order by created_at desc`;
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    email: r.email,
    role: r.role,
    expiresAt: (r.expires_at as Date).toISOString(),
  }));
}

export async function revokeInvite(actor: SessionUser, tenantId: string, id: string) {
  const res = await db()`delete from invites where id = ${id} and tenant_id = ${tenantId} and accepted_at is null`;
  if (!res.count) throw new HttpError(404, "Convite não encontrado");
  await audit(actor, "invite.revoke", id, tenantId);
}

/** Dados públicos do convite (para a tela de aceite). */
export async function peekInvite(token: string) {
  const [r] = await db()`
    select i.kind, i.email, i.role, t.name as tenant_name
    from invites i join tenants t on t.id = i.tenant_id
    where i.token_hash = ${sha256(token)} and i.accepted_at is null and i.expires_at > now() and not t.disabled`;
  if (!r) throw new HttpError(404, "Convite inválido ou expirado");
  return {
    kind: r.kind as "invite" | "reset",
    email: r.email as string,
    role: r.role as TenantRole | null,
    tenantName: r.tenant_name as string,
  };
}

/** Consome o convite: cria o usuário (invite) ou troca a senha (reset). Devolve o e-mail para o login. */
export async function acceptInvite(token: string, name: string | undefined, password: string): Promise<string> {
  const passwordHash = await hashPassword(password);
  return db().begin(async (tx) => {
    const [inv] = await tx`
      select i.id, i.kind, i.email, i.role, i.tenant_id, i.user_id
      from invites i join tenants t on t.id = i.tenant_id
      where i.token_hash = ${sha256(token)} and i.accepted_at is null and i.expires_at > now() and not t.disabled
      for update of i`;
    if (!inv) throw new HttpError(404, "Convite inválido ou expirado");

    if (inv.kind === "reset") {
      await tx`update users set password_hash = ${passwordHash} where id = ${inv.user_id}`;
      await tx`delete from sessions where user_id = ${inv.user_id}`;
    } else {
      if (!name) throw new HttpError(422, "Informe seu nome", { name: "Informe seu nome" });
      const [taken] = await tx`select 1 from users where lower(email) = lower(${inv.email})`;
      if (taken) throw new HttpError(409, "Já existe um usuário com esse e-mail");
      await tx`insert into users (tenant_id, email, name, password_hash, role)
               values (${inv.tenant_id}, ${inv.email}, ${name}, ${passwordHash}, ${inv.role})`;
    }
    await tx`update invites set accepted_at = now() where id = ${inv.id}`;
    return inv.email as string;
  });
}

/* ------------------------------ bootstrap ------------------------------ */

/** Migra o banco e cria o primeiro admin da plataforma (ADMIN_EMAIL / ADMIN_PASSWORD). */
export async function bootstrap() {
  // o Postgres do compose pode demorar alguns segundos para aceitar conexões
  for (let attempt = 1; ; attempt++) {
    try {
      await migrate();
      break;
    } catch (err) {
      if (attempt >= 30) throw err;
      console.warn(`[panel] banco indisponível (tentativa ${attempt}/30): ${(err as Error).message}`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  const sql = db();
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  const [{ n }] = await sql`select count(*)::int as n from users where role = 'platform_admin'`;

  if (n === 0) {
    if (!email || !password) {
      console.warn(
        "[panel] Nenhum admin da plataforma existe. Defina ADMIN_EMAIL e ADMIN_PASSWORD para criar o primeiro.",
      );
      return;
    }
    if (password.length < 10) throw new Error("ADMIN_PASSWORD precisa ter ao menos 10 caracteres");
    await sql`insert into users (tenant_id, email, name, password_hash, role)
              values (null, ${email}, 'Administrador', ${await hashPassword(password)}, 'platform_admin')`;
    console.log(`[panel] Admin da plataforma criado: ${email}`);
  } else if (email && password && process.env.ADMIN_FORCE_PASSWORD === "true" && password.length >= 10) {
    // recuperação: redefine a senha do admin a partir do .env
    const res = await sql`update users set password_hash = ${await hashPassword(password)}, disabled = false
                          where lower(email) = ${email} and role = 'platform_admin'`;
    if (res.count) {
      await sql`delete from sessions where user_id in (select id from users where lower(email) = ${email})`;
      console.log(`[panel] Senha do admin ${email} redefinida (ADMIN_FORCE_PASSWORD).`);
    }
  }
}
