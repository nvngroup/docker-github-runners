import { describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { canManageTeam, canReadRunners, canWriteRunners, isPlatformAdmin } from "@/lib/permissions";
import type { Role } from "@/lib/schema";
import { proxy } from "@/proxy";

describe("matriz de permissões", () => {
  const table: [Role, { read: boolean; write: boolean; team: boolean; admin: boolean }][] = [
    ["platform_admin", { read: false, write: false, team: false, admin: true }],
    ["owner", { read: true, write: true, team: true, admin: false }],
    ["operator", { read: true, write: true, team: false, admin: false }],
    ["viewer", { read: true, write: false, team: false, admin: false }],
  ];

  for (const [role, exp] of table)
    test(role, () => {
      expect(canReadRunners(role)).toBe(exp.read);
      expect(canWriteRunners(role)).toBe(exp.write);
      expect(canManageTeam(role)).toBe(exp.team);
      expect(isPlatformAdmin(role)).toBe(exp.admin);
    });
});

describe("proxy (barreira sem cookie)", () => {
  const req = (path: string, cookie?: string) =>
    new NextRequest(
      `http://panel.test${path}`,
      cookie ? { headers: { cookie: `panel_session=${cookie}` } } : undefined,
    );

  test("rotas públicas passam sem cookie", () => {
    for (const p of ["/login", "/invite/abc", "/api/auth/login", "/api/invites/abc"]) {
      const res = proxy(req(p));
      expect(res.headers.get("x-middleware-next")).toBe("1");
    }
  });

  test("API protegida sem cookie responde 401 em JSON", async () => {
    const res = proxy(req("/api/runners"));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Não autenticado" });
  });

  test("página protegida sem cookie redireciona para /login", () => {
    for (const p of ["/", "/admin", "/team", "/account"]) {
      const res = proxy(req(p));
      expect(res.status).toBe(307);
      expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
    }
  });

  test("com cookie, deixa passar (a validação real fica nas rotas)", () => {
    expect(proxy(req("/api/runners", "qualquer")).headers.get("x-middleware-next")).toBe("1");
    expect(proxy(req("/admin", "qualquer")).headers.get("x-middleware-next")).toBe("1");
  });

  test("não confunde caminhos parecidos com os públicos", () => {
    expect(proxy(req("/login/extra")).status).toBe(307);
    expect(proxy(req("/api/auth/login/x")).status).toBe(401);
    expect(proxy(req("/api/auth/me")).status).toBe(401);
  });
});
