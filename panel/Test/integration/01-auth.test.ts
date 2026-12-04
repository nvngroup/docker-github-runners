import { beforeAll, describe, expect, test } from "bun:test";
import * as loginRoute from "@/app/api/auth/login/route";
import * as logoutRoute from "@/app/api/auth/logout/route";
import * as meRoute from "@/app/api/auth/me/route";
import * as passwordRoute from "@/app/api/auth/password/route";
import * as metaRoute from "@/app/api/meta/route";
import { bootstrap } from "@/lib/accounts";
import { db } from "@/lib/db";
import { requirePage } from "@/lib/guard";
import {
  ADMIN,
  addMember,
  call,
  createTenantWithOwner,
  hasDb,
  login,
  loginAdmin,
  resetEnvironment,
  sessionCookie,
} from "../support/http";
import { RedirectError } from "../support/redirect";

/** Passos: primeiro boot, login, sessão, troca de senha, logout e guardas das páginas. */
describe.skipIf(!hasDb)("autenticação e sessão", () => {
  beforeAll(resetEnvironment);

  describe("primeiro boot (bootstrap)", () => {
    test("cria o admin da plataforma a partir de ADMIN_EMAIL/ADMIN_PASSWORD", async () => {
      const rows = await db()`select email, role, tenant_id from users`;
      expect([...rows]).toEqual([{ email: ADMIN.email, role: "platform_admin", tenant_id: null }]);
    });

    test("é idempotente: rodar de novo não duplica o admin nem roda migrations de novo", async () => {
      await bootstrap();
      const [{ n }] = await db()`select count(*)::int as n from users`;
      expect(n).toBe(1);
      const versions = await db()`select version from schema_migrations order by version`;
      expect(versions.map((v) => v.version)).toEqual([1, 2]);
    });

    test("ADMIN_FORCE_PASSWORD redefine a senha do admin e derruba as sessões", async () => {
      const old = await loginAdmin();
      process.env.ADMIN_PASSWORD = "senha-recuperada-1";
      process.env.ADMIN_FORCE_PASSWORD = "true";
      try {
        await bootstrap();
        expect((await call(meRoute.GET, { token: old })).status).toBe(401);
        await login(ADMIN.email, "senha-recuperada-1");
      } finally {
        process.env.ADMIN_PASSWORD = ADMIN.password;
        await bootstrap(); // volta à senha original
        process.env.ADMIN_FORCE_PASSWORD = "false";
      }
      await loginAdmin();
    });
  });

  describe("login", () => {
    test("credenciais corretas: 200, papel e cookie httpOnly/SameSite=Strict", async () => {
      const r = await call(loginRoute.POST, {
        method: "POST",
        body: { email: "ADMIN@test.local", password: ADMIN.password },
      });
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ ok: true, role: "platform_admin" });
      const cookie = r.res.headers.getSetCookie().join(";");
      expect(cookie).toContain("HttpOnly");
      expect(cookie.toLowerCase()).toContain("samesite=strict");
      expect(sessionCookie(r.res)).toBeTruthy();
    });

    test("senha errada e e-mail inexistente dão a mesma resposta (sem enumerar usuários)", async () => {
      const wrong = await call(loginRoute.POST, { method: "POST", body: { email: ADMIN.email, password: "errada" } });
      const unknown = await call(loginRoute.POST, {
        method: "POST",
        body: { email: "ninguem@x.io", password: "errada" },
      });
      expect(wrong.status).toBe(401);
      expect(unknown.status).toBe(401);
      expect(wrong.body).toEqual(unknown.body);
      expect(wrong.body.error).toBe("E-mail ou senha incorretos");
    });

    test("corpo inválido: 422 com erros por campo", async () => {
      const r = await call(loginRoute.POST, { method: "POST", body: { email: "nao-e-email" } });
      expect(r.status).toBe(422);
      expect(r.body.fields).toHaveProperty("email");
      expect(r.body.fields).toHaveProperty("password");
    });

    test("5 falhas seguidas (mesmo IP + e-mail) bloqueiam por 1 minuto, mesmo com a senha certa", async () => {
      const ip = "203.0.113.7";
      for (let i = 0; i < 5; i++) {
        const r = await call(loginRoute.POST, { method: "POST", ip, body: { email: ADMIN.email, password: `x${i}` } });
        expect(r.status).toBe(401);
      }
      const blocked = await call(loginRoute.POST, {
        method: "POST",
        ip,
        body: { email: ADMIN.email, password: ADMIN.password },
      });
      expect(blocked.status).toBe(429);
      expect(blocked.body.error).toBe("Muitas tentativas. Aguarde um minuto.");
      // outro IP continua podendo entrar
      expect(
        (await call(loginRoute.POST, { method: "POST", body: { email: ADMIN.email, password: ADMIN.password } }))
          .status,
      ).toBe(200);
    });

    test("registra o login na auditoria", async () => {
      const rows = await db()`select action, user_email from audit_log where action = 'auth.login'`;
      expect(rows.length).toBeGreaterThan(0);
      expect(rows[0].user_email).toBe(ADMIN.email);
    });
  });

  describe("sessão", () => {
    test("/api/auth/me sem sessão: 401; com sessão: o usuário", async () => {
      expect((await call(meRoute.GET)).status).toBe(401);
      expect((await call(meRoute.GET, { token: "token-inventado" })).status).toBe(401);
      const me = await call(meRoute.GET, { token: await loginAdmin() });
      expect(me.status).toBe(200);
      expect(me.body).toMatchObject({ email: ADMIN.email, role: "platform_admin", tenantId: null });
    });

    test("sessão expirada não vale", async () => {
      const token = await loginAdmin();
      await db()`update sessions set expires_at = now() - interval '1 second'`;
      expect((await call(meRoute.GET, { token })).status).toBe(401);
    });

    test("/api/meta do admin: sem quota de tenant, escala máxima 10", async () => {
      const r = await call(metaRoute.GET, { token: await loginAdmin() });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ maxScale: 10, quota: null, user: { role: "platform_admin" } });
    });
  });

  describe("troca de senha (Minha conta)", () => {
    test("senha atual errada: 422 no campo currentPassword", async () => {
      const r = await call(passwordRoute.POST, {
        method: "POST",
        token: await loginAdmin(),
        body: { currentPassword: "errada", newPassword: "nova-senha-123" },
      });
      expect(r.status).toBe(422);
      expect(r.body.fields).toEqual({ currentPassword: "Senha atual incorreta" });
    });

    test("senha nova fraca: 422", async () => {
      const r = await call(passwordRoute.POST, {
        method: "POST",
        token: await loginAdmin(),
        body: { currentPassword: ADMIN.password, newPassword: "curta" },
      });
      expect(r.status).toBe(422);
      expect(r.body.fields).toHaveProperty("newPassword");
    });

    test("sucesso: mantém a sessão atual, derruba as outras e a nova senha passa a valer", async () => {
      const other = await loginAdmin();
      const current = await loginAdmin();
      const r = await call(passwordRoute.POST, {
        method: "POST",
        token: current,
        body: { currentPassword: ADMIN.password, newPassword: "nova-senha-123" },
      });
      expect(r.status).toBe(200);
      expect((await call(meRoute.GET, { token: current })).status).toBe(200);
      expect((await call(meRoute.GET, { token: other })).status).toBe(401);
      await expect(login(ADMIN.email, ADMIN.password)).rejects.toThrow();
      const fresh = await login(ADMIN.email, "nova-senha-123");

      // devolve a senha original para os próximos testes
      await call(passwordRoute.POST, {
        method: "POST",
        token: fresh,
        body: { currentPassword: "nova-senha-123", newPassword: ADMIN.password },
      });
    });
  });

  describe("logout", () => {
    test("apaga a sessão no banco e o cookie", async () => {
      const token = await loginAdmin();
      const r = await call(logoutRoute.POST, { method: "POST", token });
      expect(r.status).toBe(200);
      expect(r.res.headers.getSetCookie().join(";")).toMatch(/panel_session=;/);
      expect((await call(meRoute.GET, { token })).status).toBe(401);
    });

    test("logout sem sessão não quebra", async () => {
      expect((await call(logoutRoute.POST, { method: "POST" })).status).toBe(200);
    });
  });

  describe("guardas das páginas (requirePage)", () => {
    const g = globalThis as { __testSessionToken?: string };
    const visit = async (token: string | undefined, need: Parameters<typeof requirePage>[0]) => {
      g.__testSessionToken = token;
      try {
        const user = await requirePage(need);
        return { user, redirect: undefined as string | undefined };
      } catch (err) {
        if (err instanceof RedirectError) return { user: undefined, redirect: err.url };
        throw err;
      } finally {
        g.__testSessionToken = undefined;
      }
    };

    let admin: string, owner: string, viewer: string;
    beforeAll(async () => {
      admin = await loginAdmin();
      const t = await createTenantWithOwner(admin, "guarda");
      owner = t.ownerToken;
      viewer = await addMember(admin, t.id, "viewer@guarda.test", "viewer");
    });

    test("sem sessão → /login", async () => {
      expect((await visit(undefined, "any")).redirect).toBe("/login");
    });

    test("admin da plataforma na área do tenant (/) → /admin", async () => {
      expect((await visit(admin, "tenant")).redirect).toBe("/admin");
      expect((await visit(admin, "platform")).user?.role).toBe("platform_admin");
    });

    test("usuário de tenant na área do admin → /", async () => {
      expect((await visit(owner, "platform")).redirect).toBe("/");
    });

    test("leitor na página de equipe (só owner) → /", async () => {
      expect((await visit(viewer, "owner")).redirect).toBe("/");
      expect((await visit(owner, "owner")).user?.role).toBe("owner");
      expect((await visit(viewer, "tenant")).user?.role).toBe("viewer");
    });
  });
});
