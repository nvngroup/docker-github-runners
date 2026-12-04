import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { getSession, SESSION_COOKIE, type SessionUser, sessionFromToken } from "./auth";
import { DockerError } from "./docker";
import { HttpError } from "./errors";
import { canManageTeam, canWriteRunners, isPlatformAdmin } from "./permissions";
import { type SseChannel, sseChannel, sseResponse } from "./sse";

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
  run(async () => platformCtx((await requireUser()).user), fn, status);

function platformCtx(user: SessionUser): UserCtx {
  if (!isPlatformAdmin(user.role)) throw new HttpError(403, "Acesso restrito ao admin da plataforma");
  return { user };
}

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
export async function errorMessage(err: unknown): Promise<string> {
  const body = (await toResponse(err).json()) as { error?: string };
  return body.error ?? "Erro interno";
}

/**
 * Stream SSE autenticado (ver ./sse). `guard` vale na abertura (erro → resposta JSON 401/403, como nas rotas)
 * e é reaplicado a cada ciclo: logout, sessão expirada, usuário desativado, papel rebaixado ou troca de tenant
 * encerram o stream com `event: unauthorized`.
 */
async function sessionStream<C extends UserCtx>(
  req: Request,
  guard: (user: SessionUser) => C,
  load: (ctx: C) => Promise<unknown>,
  intervalMs?: number,
): Promise<Response> {
  const s = await openSession(guard);
  if (s instanceof Response) return s;
  return sseResponse({
    signal: req.signal,
    intervalMs,
    describeError: errorMessage,
    tick: async () => {
      const ctx = await s.recheck();
      return ctx ? load(ctx) : null;
    },
  });
}

/** Sessão na abertura do stream (erro → resposta JSON) + revalidação: null se não vale mais. */
async function openSession<C extends UserCtx>(guard: (user: SessionUser) => C) {
  let first: C;
  try {
    first = guard((await requireUser()).user);
  } catch (err) {
    return toResponse(err);
  }
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const recheck = async (): Promise<C | null> => {
    const user = await sessionFromToken(token);
    if (!user || user.tenantId !== first.user.tenantId) return null;
    try {
      return guard(user);
    } catch {
      return null;
    }
  };
  return { first, recheck };
}

/**
 * Canal SSE de um tenant para streams contínuos (ex.: logs em follow), em que `run` escreve quando há dado.
 * A sessão é revalidada a cada `recheckMs`; se cair, envia `event: unauthorized` e fecha.
 * Erro em `run` vira `event: fail` com `{ error }` e fecha.
 */
export async function tenantChannel(
  req: Request,
  min: TenantMin,
  run: (ctx: TenantCtx, ch: SseChannel) => Promise<void>,
  recheckMs = 15_000,
): Promise<Response> {
  const s = await openSession((u) => tenantCtx(u, min));
  if (s instanceof Response) return s;
  return sseChannel(
    { signal: req.signal },
    async (ch) => {
      const timer = setInterval(async () => {
        const ok = await s.recheck().catch(() => s.first); // banco instável: não derruba o stream
        if (!ok && !ch.closed) {
          ch.send("unauthorized", {});
          ch.close();
        }
      }, recheckMs);
      try {
        await run(s.first, ch);
      } finally {
        clearInterval(timer);
      }
    },
    async (err, ch) => ch.send("fail", { error: await errorMessage(err) }),
  );
}

/** Stream SSE de um tenant (mesmas regras de `tenantRoute`). */
export const tenantStream = (
  req: Request,
  min: TenantMin,
  load: (ctx: TenantCtx) => Promise<unknown>,
  intervalMs?: number,
) => sessionStream(req, (u) => tenantCtx(u, min), load, intervalMs);

/** Stream SSE do admin da plataforma (mesmas regras de `platformRoute`). */
export const platformStream = (req: Request, load: (ctx: UserCtx) => Promise<unknown>, intervalMs?: number) =>
  sessionStream(req, platformCtx, load, intervalMs);
