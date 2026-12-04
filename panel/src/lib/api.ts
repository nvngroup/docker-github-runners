import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { getSession, SESSION_COOKIE, type SessionUser, sessionFromToken } from "./auth";
import { DockerError } from "./docker";
import { HttpError } from "./errors";
import { canManageTeam, canWriteRunners, isPlatformAdmin } from "./permissions";
import { sseResponse } from "./sse";

export type UserCtx = { user: SessionUser };
export type TenantCtx = { user: SessionUser; tenantId: string };

type Handler<C> = (ctx: C) => Promise<unknown>;

async function run<C>(guard: () => Promise<C>, fn: Handler<C>, status: number) {
  try {
    const ctx = await guard();
    const data = await fn(ctx);
    return data === undefined ? new NextResponse(null, { status: 204 }) : NextResponse.json(data, { status });
  } catch (err) {
    return toResponse(err);
  }
}

export function toResponse(err: unknown) {
  if (err instanceof ZodError)
    return NextResponse.json(
      {
        error: "Dados inválidos",
        fields: Object.fromEntries(err.issues.map((i) => [i.path.join("."), i.message])),
      },
      { status: 422 },
    );
  if (err instanceof DockerError) {
    if ([404, 409, 422].includes(err.status)) return NextResponse.json({ error: err.message }, { status: err.status });
    // Falha do Docker (socket, daemon, pull...): registra no log e responde 503.
    // Não usar 502/504: a Cloudflare troca o corpo por uma página de erro dela e a mensagem se perde.
    console.error(`[docker] ${err.status}: ${err.message}`);
    return NextResponse.json({ error: err.message }, { status: 503 });
  }
  if (err instanceof HttpError)
    return NextResponse.json({ error: err.message, fields: err.fields }, { status: err.status });
  console.error(err);
  return NextResponse.json({ error: "Erro interno" }, { status: 500 });
}

async function requireUser(): Promise<UserCtx> {
  const user = await getSession();
  if (!user) throw new HttpError(401, "Não autenticado");
  return { user };
}

/** Qualquer usuário autenticado. */
export const userRoute = (fn: Handler<UserCtx>, status = 200) => run(requireUser, fn, status);

/** Admin da plataforma. */
export const platformRoute = (fn: Handler<UserCtx>, status = 200) =>
  run(
    async () => {
      const ctx = await requireUser();
      if (!isPlatformAdmin(ctx.user.role)) throw new HttpError(403, "Acesso restrito ao admin da plataforma");
      return ctx;
    },
    fn,
    status,
  );

/**
 * Usuário de um tenant com o papel mínimo exigido.
 * O tenantId vem SEMPRE da sessão, nunca da requisição: um usuário não consegue apontar para outro tenant.
 */
export const tenantRoute = (min: TenantMin, fn: Handler<TenantCtx>, status = 200) =>
  run(async () => tenantCtx((await requireUser()).user, min), fn, status);

type TenantMin = "read" | "write" | "owner";

function tenantCtx(user: SessionUser, min: TenantMin): TenantCtx {
  if (!user.tenantId) throw new HttpError(403, "Esta área é para usuários de um tenant");
  const ok = min === "read" || (min === "write" ? canWriteRunners(user.role) : canManageTeam(user.role));
  if (!ok) throw new HttpError(403, "Seu papel não permite esta ação");
  return { user, tenantId: user.tenantId };
}

/** Mensagem de erro igual à que a rota JSON devolveria (e o mesmo log no servidor). */
async function errorMessage(err: unknown): Promise<string> {
  const body = (await toResponse(err).json()) as { error?: string };
  return body.error ?? "Erro interno";
}

/**
 * Stream SSE de um tenant (ver ./sse). A sessão é revalidada a cada ciclo: logout, sessão expirada,
 * usuário removido ou trocado de tenant encerram o stream com `event: unauthorized`.
 */
export async function tenantStream(
  req: Request,
  min: TenantMin,
  load: (ctx: TenantCtx) => Promise<unknown>,
  intervalMs?: number,
): Promise<Response> {
  let first: TenantCtx;
  try {
    first = tenantCtx((await requireUser()).user, min);
  } catch (err) {
    return toResponse(err);
  }
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return sseResponse({
    signal: req.signal,
    intervalMs,
    describeError: errorMessage,
    tick: async () => {
      const user = await sessionFromToken(token);
      if (!user || user.tenantId !== first.tenantId) return null;
      return load(tenantCtx(user, min));
    },
  });
}
