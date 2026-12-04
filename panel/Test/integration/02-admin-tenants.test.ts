import { beforeAll, describe, expect, test } from "bun:test";
import * as adminRunnersRoute from "@/app/api/admin/runners/route";
import * as tenantInviteRoute from "@/app/api/admin/tenants/[id]/invites/[inviteId]/route";
import * as tenantInvitesRoute from "@/app/api/admin/tenants/[id]/invites/route";
import * as tenantRoute from "@/app/api/admin/tenants/[id]/route";
import * as tenantTeamRoute from "@/app/api/admin/tenants/[id]/team/route";
import * as tenantsRoute from "@/app/api/admin/tenants/route";
import * as adminUserResetRoute from "@/app/api/admin/users/[id]/reset/route";
import * as adminUserRoute from "@/app/api/admin/users/[id]/route";
import * as loginRoute from "@/app/api/auth/login/route";
import * as meRoute from "@/app/api/auth/me/route";
import * as inviteRoute from "@/app/api/invites/[token]/route";
import * as runnersRoute from "@/app/api/runners/route";
import * as teamRoute from "@/app/api/team/route";
import { db } from "@/lib/db";
import {
  acceptInvite,
  call,
  createTenantWithOwner,
  hasDb,
  login,
  loginAdmin,
  resetEnvironment,
  sessionCookie,
} from "../support/http";

/** Passos do admin da plataforma: tenants, convites, usuários de qualquer tenant. */
describe.skipIf(!hasDb)("admin da plataforma: tenants e usuários", () => {
  let admin: string;
  let tenantId: string;
  let ownerInvite: string;

  beforeAll(async () => {
    await resetEnvironment();
    admin = await loginAdmin();
  });

  describe("tenants", () => {
    test("lista começa vazia", async () => {
      const r = await call(tenantsRoute.GET, { token: admin });
      expect(r.status).toBe(200);
      expect(r.body).toEqual([]);
    });

    test("cria tenant com quotas e convite para o owner (token mostrado uma única vez)", async () => {
      const r = await call(tenantsRoute.POST, {
        method: "POST",
        token: admin,
        body: {
          name: "Acme Corp",
          slug: "Acme",
          ownerEmail: "Dono@Acme.io",
          maxRunners: 4,
          maxInstances: 8,
          instanceCpus: 1.5,
          instanceMemoryMb: 2048,
        },
      });
      expect(r.status).toBe(201);
      expect(r.body.tenant).toMatchObject({
        name: "Acme Corp",
        slug: "acme",
        maxRunners: 4,
        maxInstances: 8,
        instanceCpus: 1.5,
        instanceMemoryMb: 2048,
        disabled: false,
        runnerCount: 0,
        instanceCount: 0,
        userCount: 0,
      });
      expect(r.body.inviteToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      tenantId = r.body.tenant.id;
      ownerInvite = r.body.inviteToken;

      // só o hash do token fica no banco
      const [inv] = await db()`select token_hash, email, role, kind from invites`;
      expect(inv).toMatchObject({ email: "dono@acme.io", role: "owner", kind: "invite" });
      expect(inv.token_hash).not.toBe(ownerInvite);
    });

    test("tenant sem owner (convite opcional) usa as quotas padrão", async () => {
      const r = await call(tenantsRoute.POST, {
        method: "POST",
        token: admin,
        body: { name: "Sem Dono", slug: "sem-dono" },
      });
      expect(r.status).toBe(201);
      expect(r.body.inviteToken).toBeUndefined();
      expect(r.body.tenant).toMatchObject({ maxRunners: 3, maxInstances: 5, instanceCpus: 2, instanceMemoryMb: 4096 });
    });

    test("slug repetido: 409 com erro no campo", async () => {
      const r = await call(tenantsRoute.POST, { method: "POST", token: admin, body: { name: "Outra", slug: "acme" } });
      expect(r.status).toBe(409);
      expect(r.body.fields).toEqual({ slug: "Identificador já usado" });
    });

    test("dados inválidos: 422", async () => {
      const r = await call(tenantsRoute.POST, { method: "POST", token: admin, body: { name: "X", slug: "-" } });
      expect(r.status).toBe(422);
      expect(Object.keys(r.body.fields).sort()).toEqual(["name", "slug"]);
    });

    test("lista ordenada por nome", async () => {
      const r = await call(tenantsRoute.GET, { token: admin });
      expect(r.body.map((t: { slug: string }) => t.slug)).toEqual(["acme", "sem-dono"]);
    });

    test("edita quotas; patch vazio é 422; tenant inexistente é 404", async () => {
      const r = await call(tenantRoute.PATCH, {
        method: "PATCH",
        token: admin,
        params: { id: tenantId },
        body: { maxRunners: 5, name: "Acme SA" },
      });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ maxRunners: 5, name: "Acme SA", maxInstances: 8 });
      expect(
        (await call(tenantRoute.PATCH, { method: "PATCH", token: admin, params: { id: tenantId }, body: {} })).status,
      ).toBe(422);
      const missing = await call(tenantRoute.PATCH, {
        method: "PATCH",
        token: admin,
        params: { id: "00000000-0000-0000-0000-000000000000" },
        body: { maxRunners: 1 },
      });
      expect(missing.status).toBe(404);
    });
  });

  describe("convite do owner (tela /invite/[token])", () => {
    test("token inválido: 404", async () => {
      const r = await call(inviteRoute.GET, { params: { token: "nao-existe" } });
      expect(r.status).toBe(404);
      expect(r.body.error).toBe("Convite inválido ou expirado");
    });

    test("mostra para quem é o convite (rota pública)", async () => {
      const r = await call(inviteRoute.GET, { params: { token: ownerInvite } });
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ kind: "invite", email: "dono@acme.io", role: "owner", tenantName: "Acme SA" });
    });

    test("aceite sem nome: 422; senha fraca: 422", async () => {
      const noName = await call(inviteRoute.POST, {
        method: "POST",
        params: { token: ownerInvite },
        body: { password: "senha-forte-1" },
      });
      expect(noName.status).toBe(422);
      expect(noName.body.fields).toEqual({ name: "Informe seu nome" });
      const weak = await call(inviteRoute.POST, {
        method: "POST",
        params: { token: ownerInvite },
        body: { name: "Dono", password: "123" },
      });
      expect(weak.status).toBe(422);
    });

    test("aceite cria a conta e já abre a sessão", async () => {
      const r = await call(inviteRoute.POST, {
        method: "POST",
        params: { token: ownerInvite },
        body: { name: "Dona Maria", password: "senha-forte-1" },
      });
      expect(r.status).toBe(200);
      const me = await call(meRoute.GET, { token: sessionCookie(r.res) });
      expect(me.body).toMatchObject({
        email: "dono@acme.io",
        name: "Dona Maria",
        role: "owner",
        tenantId,
        tenantName: "Acme SA",
      });
    });

    test("convite usado não vale de novo", async () => {
      expect((await call(inviteRoute.GET, { params: { token: ownerInvite } })).status).toBe(404);
      const again = await call(inviteRoute.POST, {
        method: "POST",
        params: { token: ownerInvite },
        body: { name: "Outro Nome", password: "senha-forte-1" },
      });
      expect(again.status).toBe(404);
    });

    test("convite expirado não vale", async () => {
      const r = await call(tenantInvitesRoute.POST, {
        method: "POST",
        token: admin,
        params: { id: tenantId },
        body: { email: "late@acme.io", role: "viewer" },
      });
      await db()`update invites set expires_at = now() - interval '1 second' where email = 'late@acme.io'`;
      expect((await call(inviteRoute.GET, { params: { token: r.body.token } })).status).toBe(404);
    });
  });

  describe("equipe de um tenant pelo admin", () => {
    let pendingInviteId: string;

    test("convida usuário; e-mail já cadastrado é 409; papel inválido é 422", async () => {
      const ok = await call(tenantInvitesRoute.POST, {
        method: "POST",
        token: admin,
        params: { id: tenantId },
        body: { email: "op@acme.io", role: "operator" },
      });
      expect(ok.status).toBe(201);
      expect(ok.body.token).toBeTruthy();

      const dup = await call(tenantInvitesRoute.POST, {
        method: "POST",
        token: admin,
        params: { id: tenantId },
        body: { email: "DONO@acme.io", role: "viewer" },
      });
      expect(dup.status).toBe(409);
      expect(dup.body.fields).toEqual({ email: "E-mail já cadastrado" });

      const bad = await call(tenantInvitesRoute.POST, {
        method: "POST",
        token: admin,
        params: { id: tenantId },
        body: { email: "x@acme.io", role: "platform_admin" },
      });
      expect(bad.status).toBe(422);
    });

    test("reenviar convite para o mesmo e-mail substitui o pendente", async () => {
      const second = await call(tenantInvitesRoute.POST, {
        method: "POST",
        token: admin,
        params: { id: tenantId },
        body: { email: "op@acme.io", role: "viewer" },
      });
      expect(second.status).toBe(201);
      const team = await call(tenantTeamRoute.GET, { token: admin, params: { id: tenantId } });
      const pending = team.body.invites.filter((i: { email: string }) => i.email === "op@acme.io");
      expect(pending).toHaveLength(1);
      expect(pending[0].role).toBe("viewer");
      pendingInviteId = pending[0].id;
    });

    test("vê usuários e convites pendentes (expirados não aparecem)", async () => {
      const r = await call(tenantTeamRoute.GET, { token: admin, params: { id: tenantId } });
      expect(r.status).toBe(200);
      expect(r.body.users.map((u: { email: string }) => u.email)).toEqual(["dono@acme.io"]);
      expect(r.body.invites.map((i: { email: string }) => i.email)).toEqual(["op@acme.io"]);
    });

    test("revoga convite; revogar de novo é 404", async () => {
      const r = await call(tenantInviteRoute.DELETE, {
        method: "DELETE",
        token: admin,
        params: { id: tenantId, inviteId: pendingInviteId },
      });
      expect(r.status).toBe(204);
      const again = await call(tenantInviteRoute.DELETE, {
        method: "DELETE",
        token: admin,
        params: { id: tenantId, inviteId: pendingInviteId },
      });
      expect(again.status).toBe(404);
    });

    test("altera papel de usuário; não deixa o tenant sem owner ativo", async () => {
      const inv = await call(tenantInvitesRoute.POST, {
        method: "POST",
        token: admin,
        params: { id: tenantId },
        body: { email: "op2@acme.io", role: "viewer" },
      });
      const memberToken = await acceptInvite(inv.body.token, "Op Dois", "senha-forte-2");
      const [member] = await db()`select id from users where email = 'op2@acme.io'`;
      const [owner] = await db()`select id from users where email = 'dono@acme.io'`;

      const promote = await call(adminUserRoute.PATCH, {
        method: "PATCH",
        token: admin,
        params: { id: member.id },
        body: { role: "operator" },
      });
      expect(promote.status).toBe(200);
      expect(promote.body.role).toBe("operator");
      // mudar o papel derruba as sessões do usuário (o papel antigo estava nelas)
      expect((await call(meRoute.GET, { token: memberToken })).status).toBe(401);

      const demote = await call(adminUserRoute.PATCH, {
        method: "PATCH",
        token: admin,
        params: { id: owner.id },
        body: { role: "viewer" },
      });
      expect(demote.status).toBe(422);
      expect(demote.body.error).toBe("O tenant precisa ter pelo menos um owner ativo");
      const disable = await call(adminUserRoute.PATCH, {
        method: "PATCH",
        token: admin,
        params: { id: owner.id },
        body: { disabled: true },
      });
      expect(disable.status).toBe(422);
      const remove = await call(adminUserRoute.DELETE, { method: "DELETE", token: admin, params: { id: owner.id } });
      expect(remove.status).toBe(422);
    });

    test("desativar usuário bloqueia o login", async () => {
      const [member] = await db()`select id from users where email = 'op2@acme.io'`;
      const r = await call(adminUserRoute.PATCH, {
        method: "PATCH",
        token: admin,
        params: { id: member.id },
        body: { disabled: true },
      });
      expect(r.body.disabled).toBe(true);
      const l = await call(loginRoute.POST, {
        method: "POST",
        body: { email: "op2@acme.io", password: "senha-forte-2" },
      });
      expect(l.status).toBe(403);
      expect(l.body.error).toBe("Usuário desativado");
      await call(adminUserRoute.PATCH, {
        method: "PATCH",
        token: admin,
        params: { id: member.id },
        body: { disabled: false },
      });
      await login("op2@acme.io", "senha-forte-2");
    });

    test("link de redefinição de senha: troca a senha e derruba as sessões", async () => {
      const [member] = await db()`select id from users where email = 'op2@acme.io'`;
      const oldSession = await login("op2@acme.io", "senha-forte-2");
      const r = await call(adminUserResetRoute.POST, { method: "POST", token: admin, params: { id: member.id } });
      expect(r.status).toBe(200);

      const peek = await call(inviteRoute.GET, { params: { token: r.body.token } });
      expect(peek.body).toMatchObject({ kind: "reset", email: "op2@acme.io", role: null });

      // no reset o nome não é pedido
      const accept = await call(inviteRoute.POST, {
        method: "POST",
        params: { token: r.body.token },
        body: { password: "senha-redefinida" },
      });
      expect(accept.status).toBe(200);
      expect((await call(meRoute.GET, { token: oldSession })).status).toBe(401);
      await expect(login("op2@acme.io", "senha-forte-2")).rejects.toThrow();
      await login("op2@acme.io", "senha-redefinida");
    });

    test("o admin não altera a própria conta nem mexe em outro admin da plataforma", async () => {
      const [me] = await db()`select id from users where role = 'platform_admin'`;
      expect(
        (
          await call(adminUserRoute.PATCH, {
            method: "PATCH",
            token: admin,
            params: { id: me.id },
            body: { disabled: true },
          })
        ).status,
      ).toBe(422);
      expect(
        (await call(adminUserRoute.DELETE, { method: "DELETE", token: admin, params: { id: me.id } })).status,
      ).toBe(422);
      const [other] = await db()`insert into users (tenant_id, email, name, password_hash, role)
                                 values (null, 'admin2@test.local', 'Admin 2', 'x', 'platform_admin') returning id`;
      expect(
        (
          await call(adminUserRoute.PATCH, {
            method: "PATCH",
            token: admin,
            params: { id: other.id },
            body: { disabled: true },
          })
        ).status,
      ).toBe(404);
      expect(
        (await call(adminUserResetRoute.POST, { method: "POST", token: admin, params: { id: other.id } })).status,
      ).toBe(404);
      await db()`delete from users where id = ${other.id}`;
    });

    test("remove usuário", async () => {
      const [member] = await db()`select id from users where email = 'op2@acme.io'`;
      expect(
        (await call(adminUserRoute.DELETE, { method: "DELETE", token: admin, params: { id: member.id } })).status,
      ).toBe(204);
      expect(
        (await call(adminUserRoute.DELETE, { method: "DELETE", token: admin, params: { id: member.id } })).status,
      ).toBe(404);
    });
  });

  describe("separação de áreas", () => {
    test("usuário de tenant não acessa nenhuma rota do admin (403)", async () => {
      const owner = await login("dono@acme.io", "senha-forte-1");
      const attempts: [unknown, object][] = [
        [tenantsRoute.GET, {}],
        [tenantsRoute.POST, { method: "POST", body: { name: "Hack", slug: "hack" } }],
        [tenantRoute.PATCH, { method: "PATCH", params: { id: tenantId }, body: { maxRunners: 100 } }],
        [tenantTeamRoute.GET, { params: { id: tenantId } }],
        [adminRunnersRoute.GET, {}],
      ];
      for (const [h, opts] of attempts) {
        const r = await call(h as never, { ...opts, token: owner });
        expect(r.status).toBe(403);
        expect(r.body.error).toBe("Acesso restrito ao admin da plataforma");
      }
    });

    test("admin da plataforma não usa as rotas de tenant (403)", async () => {
      for (const h of [runnersRoute.GET, teamRoute.GET]) {
        const r = await call(h as never, { token: admin });
        expect(r.status).toBe(403);
        expect(r.body.error).toBe("Esta área é para usuários de um tenant");
      }
    });

    test("sem sessão: 401 nas rotas do admin", async () => {
      expect((await call(tenantsRoute.GET)).status).toBe(401);
    });
  });

  describe("desativar e excluir tenant", () => {
    test("desativar derruba as sessões e bloqueia login e convites do tenant", async () => {
      const owner = await login("dono@acme.io", "senha-forte-1");
      const inv = await call(tenantInvitesRoute.POST, {
        method: "POST",
        token: admin,
        params: { id: tenantId },
        body: { email: "novo@acme.io", role: "viewer" },
      });

      const r = await call(tenantRoute.PATCH, {
        method: "PATCH",
        token: admin,
        params: { id: tenantId },
        body: { disabled: true },
      });
      expect(r.body.disabled).toBe(true);
      expect((await call(meRoute.GET, { token: owner })).status).toBe(401);

      const l = await call(loginRoute.POST, {
        method: "POST",
        body: { email: "dono@acme.io", password: "senha-forte-1" },
      });
      expect(l.status).toBe(403);
      expect(l.body.error).toBe("Tenant desativado");
      expect((await call(inviteRoute.GET, { params: { token: inv.body.token } })).status).toBe(404);
    });

    test("reativar libera o login de novo", async () => {
      await call(tenantRoute.PATCH, {
        method: "PATCH",
        token: admin,
        params: { id: tenantId },
        body: { disabled: false },
      });
      await login("dono@acme.io", "senha-forte-1");
    });

    test("excluir apaga o tenant, os usuários e registra na auditoria", async () => {
      const t = await createTenantWithOwner(admin, "efemero");
      const r = await call(tenantRoute.DELETE, { method: "DELETE", token: admin, params: { id: t.id } });
      expect(r.status).toBe(204);
      expect((await call(meRoute.GET, { token: t.ownerToken })).status).toBe(401);
      const [{ n }] = await db()`select count(*)::int as n from users where email = ${t.ownerEmail}`;
      expect(n).toBe(0);
      const [a] = await db()`select target, tenant_id from audit_log where action = 'tenant.delete'`;
      expect(a).toEqual({ target: "efemero", tenant_id: null });
      expect((await call(tenantRoute.DELETE, { method: "DELETE", token: admin, params: { id: t.id } })).status).toBe(
        404,
      );
    });
  });
});
