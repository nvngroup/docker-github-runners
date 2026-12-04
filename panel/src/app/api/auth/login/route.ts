import { type NextRequest, NextResponse } from "next/server";
import { audit } from "@/lib/accounts";
import { toResponse } from "@/lib/api";
import { login, SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth";
import { HttpError } from "@/lib/errors";
import { loginSchema } from "@/lib/schema";

// Limitação de tentativas em memória, por IP+e-mail (5 falhas) e por IP (20 falhas, contra "spray" de e-mails).
// Bloqueio de 1 minuto. Atrás de proxy reverso, repasse o IP real em X-Forwarded-For.
const attempts = new Map<string, { count: number; until: number }>();
const LIMITS = { pair: 5, ip: 20 };
const LOCK_MS = 60_000;

const locked = (key: string, max: number) => {
  const e = attempts.get(key);
  return !!e && e.count >= max && e.until > Date.now();
};
const fail = (key: string) => {
  const e = attempts.get(key);
  attempts.set(key, { count: e && e.until > Date.now() ? e.count + 1 : 1, until: Date.now() + LOCK_MS });
};

export async function POST(req: NextRequest) {
  try {
    const body = loginSchema.parse(await req.json().catch(() => ({})));
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
    const key = `${ip}|${body.email}`;
    const ipKey = `ip|${ip}`;
    if (locked(key, LIMITS.pair) || locked(ipKey, LIMITS.ip))
      throw new HttpError(429, "Muitas tentativas. Aguarde um minuto.");

    try {
      const { token, user } = await login(body.email, body.password);
      attempts.delete(key);
      await audit(user, "auth.login");
      const res = NextResponse.json({ ok: true, role: user.role });
      res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions);
      return res;
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) {
        fail(key);
        fail(ipKey);
      }
      throw err;
    }
  } catch (err) {
    return toResponse(err);
  }
}
