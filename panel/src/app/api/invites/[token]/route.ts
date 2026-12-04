import { NextResponse, type NextRequest } from "next/server";
import { acceptInvite, audit, peekInvite } from "@/lib/accounts";
import { toResponse } from "@/lib/api";
import { login, SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth";
import { acceptInviteSchema } from "@/lib/schema";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };

// Público: mostra para quem é o convite (a tela de aceite).
export async function GET(_req: NextRequest, { params }: Ctx) {
  try {
    return NextResponse.json(await peekInvite((await params).token));
  } catch (err) {
    return toResponse(err);
  }
}

// Público: consome o convite (cria a conta ou redefine a senha) e já abre a sessão.
export async function POST(req: NextRequest, { params }: Ctx) {
  try {
    const { token } = await params;
    const body = acceptInviteSchema.parse(await req.json());
    const email = await acceptInvite(token, body.name, body.password);
    const { token: session, user } = await login(email, body.password);
    await audit(user, "invite.accept");
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, session, sessionCookieOptions);
    return res;
  } catch (err) {
    return toResponse(err);
  }
}
