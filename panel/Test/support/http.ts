import { NextRequest } from "next/server";
import * as loginRoute from "@/app/api/auth/login/route";
import * as tenantsRoute from "@/app/api/admin/tenants/route";
import * as tenantInvitesRoute from "@/app/api/admin/tenants/[id]/invites/route";
import * as inviteTokenRoute from "@/app/api/invites/[token]/route";
import { bootstrap } from "@/lib/accounts";
import { SESSION_COOKIE } from "@/lib/constants";
import { db, migrate } from "@/lib/db";
import { fakeDocker } from "./fake-docker";

/** Os testes de integração só rodam com um banco descartável explícito. */
export const hasDb = Boolean(process.env.TEST_DATABASE_URL);

export const ADMIN = { email: process.env.ADMIN_EMAIL!, password: process.env.ADMIN_PASSWORD! };

const g = globalThis as { __testSessionToken?: string };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (req: NextRequest, ctx: { params: Promise<any> }) => Promise<Response> | Response;

export type CallOptions = {
  method?: string;
  path?: string;
  body?: unknown;
  /** Token de sessão (cookie). Sem ele, a chamada é anônima. */
  token?: string;
  params?: Record<string, string>;
  /** IP do cliente (X-Forwarded-For): isola o limitador de tentativas de login entre testes. */
  ip?: string;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CallResult<T = any> = { status: number; body: T; res: Response };

let ipSeq = 0;
export const uniqueIp = () => {
  ipSeq++;
  return `10.0.${Math.floor(ipSeq / 250)}.${ipSeq % 250}`;
};

/** Chama um handler de rota do App Router exatamente como o Next faria. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function call<T = any>(handler: Handler, opts: CallOptions = {}): Promise<CallResult<T>> {
  const headers = new Headers();
  if (opts.body !== undefined) headers.set("content-type", "application/json");
  if (opts.token) headers.set("cookie", `${SESSION_COOKIE}=${opts.token}`);
  headers.set("x-forwarded-for", opts.ip ?? uniqueIp());

  const req = new NextRequest(`http://panel.test${opts.path ?? "/"}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });

  g.__testSessionToken = opts.token; // lido pelo mock de next/headers (getSession)
  try {
    const res = await handler(req, { params: Promise.resolve(opts.params ?? {}) });
    const text = res.status === 204 ? "" : await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T, res };
  } finally {
    g.__testSessionToken = undefined;
  }
}

/** Token do cookie de sessão definido na resposta (login / aceite de convite). */
export function sessionCookie(res: Response): string | undefined {
  for (const c of res.headers.getSetCookie()) {
    const m = c.match(new RegExp(`${SESSION_COOKIE}=([^;]*)`));
    if (m) return m[1] || undefined;
  }
  return undefined;
}

/** Banco zerado + Docker falso limpo + admin da plataforma criado (como no boot do painel). */
export async function resetEnvironment() {
  await migrate();
  await db()`truncate audit_log, invites, sessions, runners, users, tenants restart identity cascade`;
  fakeDocker.reset();
  await bootstrap();
}

export const RUNNER_IMAGE = "myoung34/github-runner:latest";
export const DIND_IMAGE = "docker:dind";

/* ------------------------------ fluxos de usuário ------------------------------ */


/** Faz login pela rota real e devolve o token do cookie. */
export async function login(email: string, password: string): Promise<string> {
  const r = await call(loginRoute.POST, { method: "POST", path: "/api/auth/login", body: { email, password } });
  if (r.status !== 200) throw new Error(`login de ${email} falhou: ${r.status} ${JSON.stringify(r.body)}`);
  return sessionCookie(r.res)!;
}

export const loginAdmin = () => login(ADMIN.email, ADMIN.password);

/** Aceita um convite pela rota pública e devolve o token da sessão aberta. */
export async function acceptInvite(token: string, name: string, password: string): Promise<string> {
  const r = await call(inviteTokenRoute.POST, {
    method: "POST",
    path: `/api/invites/${token}`,
    params: { token },
    body: { name, password },
  });
  if (r.status !== 200) throw new Error(`aceite falhou: ${r.status} ${JSON.stringify(r.body)}`);
  return sessionCookie(r.res)!;
}

export type TenantFixture = { id: string; slug: string; ownerToken: string; ownerEmail: string };

/** Admin cria um tenant com owner convidado; o owner aceita e fica logado. */
export async function createTenantWithOwner(
  adminToken: string,
  slug: string,
  quota: Partial<{ maxRunners: number; maxInstances: number; instanceCpus: number; instanceMemoryMb: number }> = {},
): Promise<TenantFixture> {
  const ownerEmail = `owner@${slug}.test`;
  const r = await call(tenantsRoute.POST, {
    method: "POST",
    path: "/api/admin/tenants",
    token: adminToken,
    body: { name: `Tenant ${slug}`, slug, ownerEmail, ...quota },
  });
  if (r.status !== 201) throw new Error(`criar tenant falhou: ${r.status} ${JSON.stringify(r.body)}`);
  const ownerToken = await acceptInvite(r.body.inviteToken, `Owner ${slug}`, "owner-password-123");
  return { id: r.body.tenant.id, slug, ownerToken, ownerEmail };
}

/** Admin convida mais um usuário no tenant; ele aceita e fica logado. */
export async function addMember(
  adminToken: string,
  tenantId: string,
  email: string,
  role: "owner" | "operator" | "viewer",
): Promise<string> {
  const r = await call(tenantInvitesRoute.POST, {
    method: "POST",
    path: `/api/admin/tenants/${tenantId}/invites`,
    token: adminToken,
    params: { id: tenantId },
    body: { email, role },
  });
  if (r.status !== 201) throw new Error(`convite falhou: ${r.status} ${JSON.stringify(r.body)}`);
  return acceptInvite(r.body.token, `Membro ${role}`, "member-password-123");
}
