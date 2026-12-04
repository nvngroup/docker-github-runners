import { beforeAll, describe, expect, test } from "bun:test";
import * as adminUserRoute from "@/app/api/admin/users/[id]/route";
import * as loginRoute from "@/app/api/auth/login/route";
import * as meRoute from "@/app/api/auth/me/route";
import * as inviteRoute from "@/app/api/invites/[token]/route";
import * as teamInviteRoute from "@/app/api/team/invites/[id]/route";
import * as teamInvitesRoute from "@/app/api/team/invites/route";
import * as teamRoute from "@/app/api/team/route";
import * as teamUserResetRoute from "@/app/api/team/users/[id]/reset/route";
import * as teamUserRoute from "@/app/api/team/users/[id]/route";
import { db } from "@/lib/db";
import {
  acceptInvite,
  call,
  createTenantWithOwner,
  hasDb,
  login,
  loginAdmin,
  resetEnvironment,
  type TenantFixture,
} from "../support/http";

const userId = async (email: string) => (await db()`select id from users where email = ${email}`)[0].id as string;

/** Passos do owner na página Equipe: convites, papéis, desativação, redefinição de senha e atividade. */
describe.skipIf(!hasDb)("equipe do tenant (owner)", () => {
  let admin: string;
  let acme: TenantFixture;
  let other: TenantFixture;
  let operator: string;
  let viewer: string;

  beforeAll(async () => {
    await resetEnvironment();
    admin = await loginAdmin();
    acme = await createTenantWithOwner(admin, "acme");
    other = await createTenantWithOwner(admin, "globex");
  });

  test("owner convida um operador e um leitor; eles aceitam e entram", async () => {
    const op = await call(teamInvitesRoute.POST, {
      method: "POST",
      token: acme.ownerToken,
      body: { email: "op@acme.test", role: "operator" },
    });
    const vw = await call(teamInvitesRoute.POST, {
      method: "POST",
      token: acme.ownerToken,
      body: { email: "vw@acme.test", role: "viewer" },
    });
    expect(op.status).toBe(201);
    expect(vw.status).toBe(201);
    operator = await acceptInvite(op.body.token, "Operadora", "operador-123");
    viewer = await acceptInvite(vw.body.token, "Leitor", "leitor-12345");
    expect((await call(meRoute.GET, { token: operator })).body).toMatchObject({ role: "operator", tenantId: acme.id });
    expect((await call(meRoute.GET, { token: viewer })).body).toMatchObject({ role: "viewer", tenantId: acme.id });
  });

  test("convite: e-mail já usado (em qualquer tenant) é 409; dados inválidos 422", async () => {
    const dup = await call(teamInvitesRoute.POST, {
      method: "POST",
      token: acme.ownerToken,
      body: { email: other.ownerEmail, role: "viewer" },
    });
    expect(dup.status).toBe(409);
    const bad = await call(teamInvitesRoute.POST, {
      method: "POST",
      token: acme.ownerToken,
      body: { email: "x", role: "chefe" },
    });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.body.fields).sort()).toEqual(["email", "role"]);
  });

  test("página Equipe: usuários, convites pendentes e atividade do tenant", async () => {
    const pending = await call(teamInvitesRoute.POST, {
      method: "POST",
      token: acme.ownerToken,
      body: { email: "pendente@acme.test", role: "viewer" },
    });
    expect(pending.status).toBe(201);

    const r = await call(teamRoute.GET, { token: acme.ownerToken });
    expect(r.status).toBe(200);
    expect(r.body.users.map((u: { email: string; role: string }) => [u.email, u.role])).toEqual([
      ["vw@acme.test", "viewer"],
      ["op@acme.test", "operator"],
      [acme.ownerEmail, "owner"],
    ]);
    expect(r.body.invites).toHaveLength(1);
    expect(r.body.invites[0]).toMatchObject({ email: "pendente@acme.test", kind: "invite", role: "viewer" });
    expect(r.body.users[0]).not.toHaveProperty("password_hash");
  });

  test("atividade não mostra as ações do admin da plataforma nem de outros tenants", async () => {
    const r = await call(teamRoute.GET, { token: acme.ownerToken });
    const actions = r.body.audit.map((a: { action: string }) => a.action);
    expect(actions).toContain("invite.create");
    expect(actions).toContain("invite.accept");
    expect(actions).not.toContain("tenant.create"); // feito pelo admin
    expect(r.body.audit.every((a: { user: string }) => a.user !== process.env.ADMIN_EMAIL)).toBe(true);
    expect(r.body.audit.every((a: { user: string }) => a.user !== other.ownerEmail)).toBe(true);
  });

  test("operador e leitor não acessam a gestão de equipe (403)", async () => {
    for (const token of [operator, viewer]) {
      expect((await call(teamRoute.GET, { token })).status).toBe(403);
      const inv = await call(teamInvitesRoute.POST, {
        method: "POST",
        token,
        body: { email: "z@acme.test", role: "owner" },
      });
      expect(inv.status).toBe(403);
      expect(inv.body.error).toBe("Seu papel não permite esta ação");
    }
  });

  test("owner revoga convite pendente", async () => {
    const { body } = await call(teamRoute.GET, { token: acme.ownerToken });
    const id = body.invites[0].id;
    expect(
      (await call(teamInviteRoute.DELETE, { method: "DELETE", token: acme.ownerToken, params: { id } })).status,
    ).toBe(204);
    expect((await call(teamRoute.GET, { token: acme.ownerToken })).body.invites).toEqual([]);
  });

  test("owner muda o papel de um membro (a sessão dele é renovada)", async () => {
    const id = await userId("vw@acme.test");
    const r = await call(teamUserRoute.PATCH, {
      method: "PATCH",
      token: acme.ownerToken,
      params: { id },
      body: { role: "operator" },
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ email: "vw@acme.test", role: "operator" });
    expect((await call(meRoute.GET, { token: viewer })).status).toBe(401);
    viewer = await login("vw@acme.test", "leitor-12345");
    expect((await call(meRoute.GET, { token: viewer })).body.role).toBe("operator");
    await call(teamUserRoute.PATCH, {
      method: "PATCH",
      token: acme.ownerToken,
      params: { id },
      body: { role: "viewer" },
    });
    viewer = await login("vw@acme.test", "leitor-12345");
  });

  test("owner não altera nem remove a própria conta", async () => {
    const me = await userId(acme.ownerEmail);
    const patch = await call(teamUserRoute.PATCH, {
      method: "PATCH",
      token: acme.ownerToken,
      params: { id: me },
      body: { role: "viewer" },
    });
    expect(patch.status).toBe(422);
    expect(patch.body.error).toBe("Você não pode alterar a própria conta aqui");
    const del = await call(teamUserRoute.DELETE, { method: "DELETE", token: acme.ownerToken, params: { id: me } });
    expect(del.status).toBe(422);
  });

  test("com dois owners, um pode rebaixar o outro, mas o último owner ativo fica", async () => {
    const opId = await userId("op@acme.test");
    await call(teamUserRoute.PATCH, {
      method: "PATCH",
      token: acme.ownerToken,
      params: { id: opId },
      body: { role: "owner" },
    });
    const owner2 = await login("op@acme.test", "operador-123");

    // owner2 rebaixa o owner original: permitido, ainda resta owner2
    const firstId = await userId(acme.ownerEmail);
    const demote = await call(teamUserRoute.PATCH, {
      method: "PATCH",
      token: owner2,
      params: { id: firstId },
      body: { role: "operator" },
    });
    expect(demote.status).toBe(200);

    // agora owner2 é o último; nem o admin consegue rebaixá-lo
    const last = await call(adminUserRoute.PATCH, {
      method: "PATCH",
      token: admin,
      params: { id: opId },
      body: { role: "viewer" },
    });
    expect(last.status).toBe(422);

    // volta ao estado original
    await call(teamUserRoute.PATCH, {
      method: "PATCH",
      token: owner2,
      params: { id: firstId },
      body: { role: "owner" },
    });
    acme.ownerToken = await login(acme.ownerEmail, "owner-password-123");
    await call(teamUserRoute.PATCH, {
      method: "PATCH",
      token: acme.ownerToken,
      params: { id: opId },
      body: { role: "operator" },
    });
    operator = await login("op@acme.test", "operador-123");
  });

  test("desativar membro derruba a sessão e bloqueia o login; reativar libera", async () => {
    const id = await userId("vw@acme.test");
    const r = await call(teamUserRoute.PATCH, {
      method: "PATCH",
      token: acme.ownerToken,
      params: { id },
      body: { disabled: true },
    });
    expect(r.body.disabled).toBe(true);
    expect((await call(meRoute.GET, { token: viewer })).status).toBe(401);
    const l = await call(loginRoute.POST, {
      method: "POST",
      body: { email: "vw@acme.test", password: "leitor-12345" },
    });
    expect(l.status).toBe(403);
    await call(teamUserRoute.PATCH, {
      method: "PATCH",
      token: acme.ownerToken,
      params: { id },
      body: { disabled: false },
    });
    viewer = await login("vw@acme.test", "leitor-12345");
  });

  test("owner gera link de redefinição de senha para um membro", async () => {
    const id = await userId("vw@acme.test");
    const r = await call(teamUserResetRoute.POST, { method: "POST", token: acme.ownerToken, params: { id } });
    expect(r.status).toBe(200);
    const listed = await call(teamRoute.GET, { token: acme.ownerToken });
    expect(listed.body.invites).toEqual([
      expect.objectContaining({ kind: "reset", email: "vw@acme.test", role: null }),
    ]);

    await call(inviteRoute.POST, {
      method: "POST",
      params: { token: r.body.token },
      body: { password: "leitor-novo-1" },
    });
    viewer = await login("vw@acme.test", "leitor-novo-1");
    expect((await call(teamRoute.GET, { token: acme.ownerToken })).body.invites).toEqual([]);
  });

  describe("isolamento entre tenants", () => {
    test("owner de outro tenant não altera, redefine nem remove membros daqui (404)", async () => {
      const id = await userId("vw@acme.test");
      const t = other.ownerToken;
      expect(
        (await call(teamUserRoute.PATCH, { method: "PATCH", token: t, params: { id }, body: { disabled: true } }))
          .status,
      ).toBe(404);
      expect((await call(teamUserResetRoute.POST, { method: "POST", token: t, params: { id } })).status).toBe(404);
      expect((await call(teamUserRoute.DELETE, { method: "DELETE", token: t, params: { id } })).status).toBe(404);
      const team = await call(teamRoute.GET, { token: t });
      expect(team.body.users.map((u: { email: string }) => u.email)).toEqual([other.ownerEmail]);
    });

    test("owner não revoga convite de outro tenant (404)", async () => {
      await call(teamInvitesRoute.POST, {
        method: "POST",
        token: acme.ownerToken,
        body: { email: "alvo@acme.test", role: "viewer" },
      });
      const [inv] = await db()`select id from invites where email = 'alvo@acme.test'`;
      expect(
        (await call(teamInviteRoute.DELETE, { method: "DELETE", token: other.ownerToken, params: { id: inv.id } }))
          .status,
      ).toBe(404);
    });

    test("owner não mexe no admin da plataforma (404)", async () => {
      const [a] = await db()`select id from users where role = 'platform_admin'`;
      expect(
        (
          await call(teamUserRoute.PATCH, {
            method: "PATCH",
            token: acme.ownerToken,
            params: { id: a.id },
            body: { disabled: true },
          })
        ).status,
      ).toBe(404);
    });
  });

  test("owner remove um membro", async () => {
    const id = await userId("vw@acme.test");
    expect(
      (await call(teamUserRoute.DELETE, { method: "DELETE", token: acme.ownerToken, params: { id } })).status,
    ).toBe(204);
    expect((await call(meRoute.GET, { token: viewer })).status).toBe(401);
    const audit = (await call(teamRoute.GET, { token: acme.ownerToken })).body.audit;
    expect(audit[0]).toMatchObject({ action: "user.delete", target: "vw@acme.test", user: acme.ownerEmail });
  });
});
