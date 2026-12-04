import { cookies } from "next/headers";
import { SESSION_COOKIE, SESSION_TTL_S } from "./constants";
import { DUMMY_HASH, randomToken, sha256, verifyPassword } from "./crypto";
import { db } from "./db";
import { HttpError } from "./errors";
import type { Role } from "./schema";

export { SESSION_COOKIE };

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  tenantId: string | null;
  tenantName: string | null;
};

export const sessionCookieOptions = {
  httpOnly: true,
  sameSite: "strict" as const,
  secure: process.env.COOKIE_SECURE === "true",
  path: "/",
  maxAge: SESSION_TTL_S,
};

/** Valida credenciais e abre uma sessão. Devolve o token (vai no cookie; só o hash fica no banco). */
export async function login(email: string, password: string): Promise<{ token: string; user: SessionUser }> {
  const sql = db();
  const [row] = await sql`
    select u.id, u.email, u.name, u.role, u.tenant_id, u.password_hash, u.disabled,
           t.name as tenant_name, coalesce(t.disabled, false) as tenant_disabled
    from users u left join tenants t on t.id = u.tenant_id
    where lower(u.email) = lower(${email})`;

  // Sempre gasta o custo do scrypt, exista o usuário ou não.
  const ok = await verifyPassword(password, row?.password_hash ?? DUMMY_HASH);
  if (!row || !ok) throw new HttpError(401, "E-mail ou senha incorretos");
  if (row.disabled) throw new HttpError(403, "Usuário desativado");
  if (row.tenant_disabled) throw new HttpError(403, "Tenant desativado");

  const token = randomToken();
  await sql`delete from sessions where expires_at < now()`;
  await sql`insert into sessions (token_hash, user_id, expires_at)
            values (${sha256(token)}, ${row.id}, now() + make_interval(secs => ${SESSION_TTL_S}))`;

  return {
    token,
    user: {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      tenantId: row.tenant_id,
      tenantName: row.tenant_name,
    },
  };
}

export async function sessionFromToken(token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  const [row] = await db()`
    select u.id, u.email, u.name, u.role, u.tenant_id, t.name as tenant_name
    from sessions s
    join users u on u.id = s.user_id
    left join tenants t on t.id = u.tenant_id
    where s.token_hash = ${sha256(token)} and s.expires_at > now()
      and not u.disabled and coalesce(not t.disabled, true)`;
  return row
    ? {
        id: row.id,
        email: row.email,
        name: row.name,
        role: row.role,
        tenantId: row.tenant_id,
        tenantName: row.tenant_name,
      }
    : null;
}

/** Usuário da requisição atual (cookie → banco). Chamado em toda rota e página protegida. */
export async function getSession(): Promise<SessionUser | null> {
  return sessionFromToken((await cookies()).get(SESSION_COOKIE)?.value);
}

export async function destroySession(token: string | undefined) {
  if (token) await db()`delete from sessions where token_hash = ${sha256(token)}`;
}

/** Encerra todas as sessões do usuário (exceto, opcionalmente, a atual). */
export async function destroyUserSessions(userId: string, exceptToken?: string) {
  await db()`delete from sessions where user_id = ${userId}
             and (${exceptToken ?? null}::text is null or token_hash <> ${exceptToken ? sha256(exceptToken) : ""})`;
}
