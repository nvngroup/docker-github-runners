import { type NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/constants";

const PUBLIC = [/^\/login$/, /^\/invite\//, /^\/api\/auth\/login$/, /^\/api\/invites\//];

/**
 * Barreira de primeira linha: sem cookie, nem chega às páginas. A validação real (sessão no banco, papel,
 * tenant) é feita em cada rota e página — o proxy sozinho nunca é a única proteção.
 */
export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PUBLIC.some((re) => re.test(pathname))) return NextResponse.next();
  if (req.cookies.get(SESSION_COOKIE)?.value) return NextResponse.next();

  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Não autenticado" }, { status: 401 });
  return NextResponse.redirect(new URL("/login", req.url));
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
