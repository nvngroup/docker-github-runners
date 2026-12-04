import { beforeAll, describe, expect, test } from "bun:test";
import * as adoptRoute from "@/app/api/admin/legacy/[name]/adopt/route";
import * as legacyRoute from "@/app/api/admin/legacy/route";
import * as adminRunnerActionRoute from "@/app/api/admin/runners/[tenantId]/[name]/[action]/route";
import * as adminRunnerRoute from "@/app/api/admin/runners/[tenantId]/[name]/route";
import * as adminRunnersRoute from "@/app/api/admin/runners/route";
import * as tenantRoute from "@/app/api/admin/tenants/[id]/route";
import * as meRoute from "@/app/api/auth/me/route";
import * as runnersRoute from "@/app/api/runners/route";
import { db } from "@/lib/db";
import { fakeDocker } from "../support/fake-docker";
import {
  call,
  createTenantWithOwner,
  hasDb,
  loginAdmin,
  RUNNER_IMAGE,
  resetEnvironment,
  type TenantFixture,
} from "../support/http";

const L = {
  managed: "io.runner-panel.managed",
  runner: "io.runner-panel.runner",
  role: "io.runner-panel.role",
  legacy: "io.runner-panel.config",
};

const runner = (name: string, scale = 1) => ({
  name,
  scope: "repo",
  repoUrl: `https://github.com/acme/${name}`,
  accessToken: `ghp_${name}`,
  scale,
});

const runnerContainers = async (tenantId: string, name: string) => {
  const [row] = await db()`select id from runners where tenant_id = ${tenantId} and name = ${name}`;
  return row ? fakeDocker.byLabel({ [L.runner]: row.id }) : [];
};

/** Passos do admin na aba Runners (todos os tenants) e na migração de runners legados. */
describe.skipIf(!hasDb)("admin da plataforma: runners de todos os tenants e legados", () => {
  let admin: string;
  let acme: TenantFixture;
  let globex: TenantFixture;

  beforeAll(async () => {
    await resetEnvironment();
    admin = await loginAdmin();
    acme = await createTenantWithOwner(admin, "acme");
    globex = await createTenantWithOwner(admin, "globex");
    await call(runnersRoute.POST, { method: "POST", token: acme.ownerToken, body: runner("build", 2) });
    await call(runnersRoute.POST, { method: "POST", token: globex.ownerToken, body: runner("build") });
    await call(runnersRoute.POST, { method: "POST", token: globex.ownerToken, body: runner("deploy") });
  });

  describe("runners de todos os tenants", () => {
    test("lista tudo, com o tenant de cada runner, ordenado por tenant e nome", async () => {
      const r = await call(adminRunnersRoute.GET, { token: admin });
      expect(r.status).toBe(200);
      expect(
        r.body.map((x: { tenantName: string; name: string; state: string }) => [x.tenantName, x.name, x.state]),
      ).toEqual([
        ["Tenant acme", "build", "running"],
        ["Tenant globex", "build", "running"],
        ["Tenant globex", "deploy", "running"],
      ]);
      expect(r.body[0].tenantId).toBe(acme.id);
      expect(JSON.stringify(r.body)).not.toContain("ghp_");
    });

    test("admin para o runner de um tenant específico (mesmo nome em outro tenant não é afetado)", async () => {
      const r = await call(adminRunnerActionRoute.POST, {
        method: "POST",
        token: admin,
        params: { tenantId: globex.id, name: "build", action: "stop" },
      });
      expect(r.status).toBe(200);
      expect(r.body.state).toBe("stopped");
      expect((await runnerContainers(acme.id, "build")).every((c) => c.State === "running")).toBe(true);
      await call(adminRunnerActionRoute.POST, {
        method: "POST",
        token: admin,
        params: { tenantId: globex.id, name: "build", action: "start" },
      });
    });

    test("ação desconhecida: 422; runner inexistente: 404", async () => {
      const bad = await call(adminRunnerActionRoute.POST, {
        method: "POST",
        token: admin,
        params: { tenantId: acme.id, name: "build", action: "rm" },
      });
      expect(bad.status).toBe(422);
      const missing = await call(adminRunnerActionRoute.POST, {
        method: "POST",
        token: admin,
        params: { tenantId: acme.id, name: "nada", action: "stop" },
      });
      expect(missing.status).toBe(404);
    });

    test("owner de tenant não usa as rotas de admin (403)", async () => {
      const r = await call(adminRunnerActionRoute.POST, {
        method: "POST",
        token: acme.ownerToken,
        params: { tenantId: globex.id, name: "build", action: "stop" },
      });
      expect(r.status).toBe(403);
      expect(
        (
          await call(adminRunnerRoute.DELETE, {
            method: "DELETE",
            token: acme.ownerToken,
            params: { tenantId: globex.id, name: "build" },
          })
        ).status,
      ).toBe(403);
    });

    test("admin exclui o runner de um tenant e registra na auditoria do tenant", async () => {
      const r = await call(adminRunnerRoute.DELETE, {
        method: "DELETE",
        token: admin,
        params: { tenantId: globex.id, name: "deploy" },
      });
      expect(r.status).toBe(204);
      expect(
        (await call(runnersRoute.GET, { token: globex.ownerToken })).body.map((x: { name: string }) => x.name),
      ).toEqual(["build"]);
      const [a] = await db()`select action, target, tenant_id from audit_log where action = 'admin.runner.delete'`;
      expect(a).toEqual({ action: "admin.runner.delete", target: "deploy", tenant_id: globex.id });
    });
  });

  describe("desativar e excluir tenant com runners", () => {
    test("desativar para todos os runners do tenant (sem apagar) e derruba as sessões", async () => {
      const r = await call(tenantRoute.PATCH, {
        method: "PATCH",
        token: admin,
        params: { id: globex.id },
        body: { disabled: true },
      });
      expect(r.status).toBe(200);
      const cs = await runnerContainers(globex.id, "build");
      expect(cs).toHaveLength(2);
      expect(cs.every((c) => c.State === "exited")).toBe(true);
      expect((await call(meRoute.GET, { token: globex.ownerToken })).status).toBe(401);
      // os outros tenants seguem rodando
      expect((await runnerContainers(acme.id, "build")).every((c) => c.State === "running")).toBe(true);
    });

    test("excluir o tenant remove containers, redes e volumes dos runners dele", async () => {
      const [row] = await db()`select id from runners where tenant_id = ${globex.id}`;
      const short = (row.id as string).slice(0, 8);
      const r = await call(tenantRoute.DELETE, { method: "DELETE", token: admin, params: { id: globex.id } });
      expect(r.status).toBe(204);
      expect(fakeDocker.byLabel({ [L.runner]: row.id })).toEqual([]);
      expect([...fakeDocker.networks.keys()].some((n) => n.includes(short))).toBe(false);
      expect([...fakeDocker.volumes.keys()].some((n) => n.includes(short))).toBe(false);
      expect((await db()`select 1 from runners where tenant_id = ${globex.id}`).length).toBe(0);
    });
  });

  describe("runners legados (criados antes do multi-tenant)", () => {
    const seedLegacy = (name: string, count: number, opts: { token?: string } = {}) => {
      const cfg = { name, scope: "org", orgName: "acme", labels: "legacy", image: "old/runner:1" };
      return Array.from({ length: count }, (_, i) =>
        fakeDocker.seed({
          Name: `legacy-${name}-${i + 1}`,
          Image: "old/runner:1",
          State: "running",
          Env: opts.token === "" ? ["ORG_NAME=acme"] : [`ACCESS_TOKEN=${opts.token ?? "ghp_legacy"}`, "ORG_NAME=acme"],
          Labels: { [L.managed]: "true", [L.legacy]: JSON.stringify(cfg) },
        }),
      );
    };

    let oldIds: string[];

    beforeAll(() => {
      oldIds = seedLegacy("velho", 2).map((c) => c.Id);
      seedLegacy("sem-token", 1, { token: "" });
      seedLegacy("grande", 3);
      // containers sem label de config ou com JSON quebrado são ignorados
      fakeDocker.seed({ Name: "qualquer", Image: "x", Labels: { [L.managed]: "true" } });
      fakeDocker.seed({ Name: "quebrado", Image: "x", Labels: { [L.managed]: "true", [L.legacy]: "{nao-json" } });
    });

    test("lista os legados agrupados por nome", async () => {
      const r = await call(legacyRoute.GET, { token: admin });
      expect(r.status).toBe(200);
      const byName = Object.fromEntries(r.body.map((x: { name: string }) => [x.name, x]));
      expect(Object.keys(byName).sort()).toEqual(["grande", "sem-token", "velho"]);
      expect(byName.velho).toEqual({
        name: "velho",
        instances: 2,
        state: "running",
        scope: "org",
        target: "acme",
        image: "old/runner:1",
      });
    });

    test("tenant inválido: 422; legado inexistente: 404", async () => {
      expect(
        (
          await call(adoptRoute.POST, {
            method: "POST",
            token: admin,
            params: { name: "velho" },
            body: { tenantId: "x" },
          })
        ).status,
      ).toBe(422);
      const r = await call(adoptRoute.POST, {
        method: "POST",
        token: admin,
        params: { name: "nao-existe" },
        body: { tenantId: acme.id },
      });
      expect(r.status).toBe(404);
      expect(r.body.error).toBe("Runner legado não encontrado");
    });

    test("legado sem ACCESS_TOKEN: 422", async () => {
      const r = await call(adoptRoute.POST, {
        method: "POST",
        token: admin,
        params: { name: "sem-token" },
        body: { tenantId: acme.id },
      });
      expect(r.status).toBe(422);
      expect(r.body.error).toBe("O runner legado não tem ACCESS_TOKEN");
    });

    test("sem quota no tenant: 422 e os containers antigos continuam intactos e rodando", async () => {
      // acme já usa 2 instâncias; com limite 4, as 3 do "grande" não cabem
      await call(tenantRoute.PATCH, {
        method: "PATCH",
        token: admin,
        params: { id: acme.id },
        body: { maxInstances: 4 },
      });
      const r = await call(adoptRoute.POST, {
        method: "POST",
        token: admin,
        params: { name: "grande" },
        body: { tenantId: acme.id },
      });
      expect(r.status).toBe(422);
      const left = [...fakeDocker.containers.values()].filter((c) => c.Name.startsWith("legacy-grande"));
      expect(left).toHaveLength(3);
      expect(left.every((c) => c.State === "running")).toBe(true);
      await call(tenantRoute.PATCH, {
        method: "PATCH",
        token: admin,
        params: { id: acme.id },
        body: { maxInstances: 5 },
      });
    });

    test("se o Docker falhar ao subir os novos, os antigos voltam a rodar", async () => {
      fakeDocker.failNext("POST", /^\/containers\/create$/, 500, "falha ao criar");
      const r = await call(adoptRoute.POST, {
        method: "POST",
        token: admin,
        params: { name: "velho" },
        body: { tenantId: acme.id },
      });
      expect(r.status).toBe(503);
      expect(oldIds.every((id) => fakeDocker.containers.get(id)?.State === "running")).toBe(true);
      expect((await db()`select 1 from runners where name = 'velho'`).length).toBe(0);
    });

    test("adota: recria no modelo novo (dind, imagem fixa) dentro do tenant e remove os antigos", async () => {
      const r = await call(adoptRoute.POST, {
        method: "POST",
        token: admin,
        params: { name: "velho" },
        body: { tenantId: acme.id },
      });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({
        name: "velho",
        state: "running",
        config: { scope: "org", orgName: "acme", labels: "legacy", scale: 2, docker: "dind", image: RUNNER_IMAGE },
      });
      expect(oldIds.some((id) => fakeDocker.containers.has(id))).toBe(false);

      const cs = await runnerContainers(acme.id, "velho");
      expect(cs.filter((c) => c.Labels[L.role] === "runner")).toHaveLength(2);
      expect(cs.filter((c) => c.Labels[L.role] === "dind")).toHaveLength(2);
      const tokenEnv = cs.find((c) => c.Labels[L.role] === "runner")!.Env.find((e) => e.startsWith("ACCESS_TOKEN="));
      expect(tokenEnv).toBe("ACCESS_TOKEN=ghp_legacy");

      // o owner do tenant passa a ver e gerenciar o runner
      const list = await call(runnersRoute.GET, { token: acme.ownerToken });
      expect(list.body.map((x: { name: string }) => x.name)).toEqual(["build", "velho"]);
    });

    test("o adotado some da lista de legados; adotar de novo é 404", async () => {
      const r = await call(legacyRoute.GET, { token: admin });
      expect(r.body.map((x: { name: string }) => x.name).sort()).toEqual(["grande", "sem-token"]);
      expect(
        (
          await call(adoptRoute.POST, {
            method: "POST",
            token: admin,
            params: { name: "velho" },
            body: { tenantId: acme.id },
          })
        ).status,
      ).toBe(404);
    });

    test("nome já usado no tenant: 409", async () => {
      await call(tenantRoute.PATCH, {
        method: "PATCH",
        token: admin,
        params: { id: acme.id },
        body: { maxRunners: 5 },
      });
      seedLegacy("build", 1);
      const r = await call(adoptRoute.POST, {
        method: "POST",
        token: admin,
        params: { name: "build" },
        body: { tenantId: acme.id },
      });
      expect(r.status).toBe(409);
      expect(r.body.error).toBe('O tenant já tem um runner "build"');
    });

    test("owner de tenant não vê nem adota legados (403)", async () => {
      expect((await call(legacyRoute.GET, { token: acme.ownerToken })).status).toBe(403);
      expect(
        (
          await call(adoptRoute.POST, {
            method: "POST",
            token: acme.ownerToken,
            params: { name: "grande" },
            body: { tenantId: acme.id },
          })
        ).status,
      ).toBe(403);
    });
  });
});
