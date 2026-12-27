import { beforeAll, describe, expect, test } from "bun:test";
import * as metaRoute from "@/app/api/meta/route";
import * as runnerActionRoute from "@/app/api/runners/[name]/[action]/route";
import * as runnerLogsRoute from "@/app/api/runners/[name]/logs/route";
import * as runnerRoute from "@/app/api/runners/[name]/route";
import * as runnersRoute from "@/app/api/runners/route";
import * as teamRoute from "@/app/api/team/route";
import { db } from "@/lib/db";
import { type FakeContainer, fakeDocker } from "../support/fake-docker";
import { fakeGithub } from "../support/fake-github";
import {
  addMember,
  call,
  createTenantWithOwner,
  DIND_IMAGE,
  hasDb,
  loginAdmin,
  RUNNER_IMAGE,
  resetEnvironment,
  type TenantFixture,
} from "../support/http";

const L = {
  runner: "io.runner-panel.runner",
  role: "io.runner-panel.role",
  instance: "io.runner-panel.instance",
  tenant: "io.runner-panel.tenant",
};

const config = (over: Record<string, unknown> = {}) => ({
  name: "ci",
  scope: "repo",
  repoUrl: "https://github.com/acme/app",
  accessToken: "ghp_token_original",
  scale: 2,
  labels: "linux,x64",
  runnerGroup: "default",
  ephemeral: true,
  extraEnv: [{ key: "FOO", value: "bar" }],
  ...over,
});

const runnerId = async (name: string) => (await db()`select id from runners where name = ${name}`)[0].id as string;

/** Containers do runner no Docker falso, por papel e instância. */
async function containers(name: string) {
  const id = await runnerId(name);
  const all = fakeDocker.byLabel({ [L.runner]: id });
  const pick = (role: string, i: number) =>
    all.find((c) => c.Labels[L.role] === role && c.Labels[L.instance] === String(i));
  return { id, all, runner: (i: number) => pick("runner", i), dind: (i: number) => pick("dind", i) };
}

const env = (c: FakeContainer | undefined): Record<string, string> =>
  Object.fromEntries((c?.Env ?? []).map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)]));

/** Passos da tela principal (Dashboard): criar, ver, escalar, editar, ligar/desligar, logs, excluir. */
describe.skipIf(!hasDb)("runners do tenant", () => {
  let admin: string;
  let acme: TenantFixture;
  let other: TenantFixture;
  let operator: string;
  let viewer: string;

  beforeAll(async () => {
    await resetEnvironment();
    admin = await loginAdmin();
    acme = await createTenantWithOwner(admin, "acme", {
      maxRunners: 2,
      maxInstances: 4,
      instanceCpus: 1.5,
      instanceMemoryMb: 1024,
    });
    other = await createTenantWithOwner(admin, "globex");
    operator = await addMember(admin, acme.id, "op@acme.test", "operator");
    viewer = await addMember(admin, acme.id, "vw@acme.test", "viewer");
  });

  test("Dashboard vazio mostra quotas e uso zerado", async () => {
    const meta = await call(metaRoute.GET, { token: viewer });
    expect(meta.body).toMatchObject({
      maxScale: 10,
      quota: {
        limits: { maxRunners: 2, maxInstances: 4, instanceCpus: 1.5, instanceMemoryMb: 1024 },
        usage: { runners: 0, instances: 0 },
      },
    });
    expect((await call(runnersRoute.GET, { token: viewer })).body).toEqual([]);
  });

  describe("criar", () => {
    test("leitor não cria (403)", async () => {
      const r = await call(runnersRoute.POST, { method: "POST", token: viewer, body: config() });
      expect(r.status).toBe(403);
    });

    test("sem token de acesso: 422 no campo accessToken", async () => {
      const r = await call(runnersRoute.POST, { method: "POST", token: operator, body: config({ accessToken: "" }) });
      expect(r.status).toBe(422);
      expect(r.body.fields).toEqual({ accessToken: "Obrigatório" });
    });

    test("configuração inválida: 422 com erros por campo, nada criado no Docker", async () => {
      const r = await call(runnersRoute.POST, {
        method: "POST",
        token: operator,
        body: config({ repoUrl: "nao-e-url", scale: 11, extraEnv: [{ key: "DOCKER_HOST", value: "tcp://host" }] }),
      });
      expect(r.status).toBe(422);
      expect(Object.keys(r.body.fields).sort()).toEqual(["extraEnv.0.key", "repoUrl", "scale"]);
      expect(fakeDocker.containers.size).toBe(0);
    });

    test("operador cria runner com 2 instâncias: 201 e já em execução", async () => {
      const r = await call(runnersRoute.POST, { method: "POST", token: operator, body: config() });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({
        name: "ci",
        state: "running",
        config: { scope: "repo", scale: 2, docker: "dind", image: RUNNER_IMAGE, labels: "linux,x64", ephemeral: true },
      });
      expect(r.body.instances.map((i: { index: number; state: string }) => [i.index, i.state])).toEqual([
        [1, "running"],
        [2, "running"],
      ]);
    });

    test("atividade de cada instância vem do GitHub (online/busy), consultado com o PAT do runner", async () => {
      fakeGithub.reset();
      fakeGithub.runners = [
        { name: "ci", status: "online", busy: true },
        { name: "ci-2", status: "online", busy: false },
        { name: "outro-runner", status: "online", busy: true },
      ];
      const r = await call(runnerRoute.GET, { token: viewer, params: { name: "ci" } });
      expect(r.body.instances.map((i: { activity: string }) => i.activity)).toEqual(["busy", "idle"]);
      expect(fakeGithub.calls[0]).toEqual({
        url: "https://api.github.com/repos/acme/app/actions/runners?per_page=100&page=1",
        auth: "Bearer ghp_token_original",
      });

      // rodando, mas ainda offline / não registrado no GitHub = ligando
      fakeGithub.reset();
      fakeGithub.runners = [{ name: "ci", status: "offline", busy: false }];
      const starting = await call(runnerRoute.GET, { token: viewer, params: { name: "ci" } });
      expect(starting.body.instances.map((i: { activity: string }) => i.activity)).toEqual(["starting", "starting"]);

      // GitHub indisponível (ex.: token sem permissão): sem atividade, mas a listagem continua funcionando
      fakeGithub.reset();
      fakeGithub.status = 401;
      const failed = await call(runnerRoute.GET, { token: viewer, params: { name: "ci" } });
      expect(failed.status).toBe(200);
      expect(failed.body.instances.map((i: { activity: unknown }) => i.activity)).toEqual([null, null]);
      fakeGithub.reset();
    });

    test("o token nunca volta para o navegador e fica cifrado no banco", async () => {
      const r = await call(runnerRoute.GET, { token: operator, params: { name: "ci" } });
      expect(JSON.stringify(r.body)).not.toContain("ghp_token_original");
      expect(r.body.config).not.toHaveProperty("accessToken");
      const [row] = await db()`select token_enc, config from runners where name = 'ci'`;
      expect(row.token_enc).toMatch(/^v1:/);
      expect(row.token_enc).not.toContain("ghp_token_original");
      expect(JSON.stringify(row.config)).not.toContain("ghp_token_original");
    });

    test("baixa as imagens que faltam (runner e dind)", () => {
      expect(fakeDocker.images.has(RUNNER_IMAGE)).toBe(true);
      expect(fakeDocker.images.has(DIND_IMAGE)).toBe(true);
    });

    test("cada instância é isolada: rede, volume, dind próprio e runner", async () => {
      const c = await containers("ci");
      const short = c.id.slice(0, 8);
      expect(c.all).toHaveLength(4);
      for (const i of [1, 2]) {
        expect(fakeDocker.networks.has(`gh-net-${short}-${i}`)).toBe(true);
        expect(fakeDocker.volumes.has(`gh-work-${short}-${i}`)).toBe(true);
        expect(c.runner(i)?.Name).toBe(`gh-runner-${short}-${i}`);
        expect(c.dind(i)?.Name).toBe(`gh-dind-${short}-${i}`);
        expect(c.runner(i)?.Labels[L.tenant]).toBe(acme.id);
      }
    });

    test("dind: privilegiado, com os limites de CPU/memória do tenant, sem TLS, na rede da instância", async () => {
      const d = (await containers("ci")).dind(1)!;
      expect(d.Image).toBe(DIND_IMAGE);
      expect(d.Env).toEqual(["DOCKER_TLS_CERTDIR="]);
      expect(d.HostConfig).toMatchObject({
        Privileged: true,
        Memory: 1024 * 1024 * 1024,
        NanoCpus: 1.5e9,
        RestartPolicy: { Name: "unless-stopped" },
      });
      expect(d.HostConfig.NetworkMode).toMatch(/^gh-net-/);
      expect(d.HostConfig).toMatchObject({ PidsLimit: 2048, Init: true, MemorySwap: 1024 * 1024 * 1024 });
    });

    test("runner: variáveis do GitHub, fala com o próprio dind e NÃO monta o docker.sock do host", async () => {
      const c = await containers("ci");
      const e1 = env(c.runner(1));
      expect(e1).toMatchObject({
        ACCESS_TOKEN: "ghp_token_original",
        REPO_URL: "https://github.com/acme/app",
        RUNNER_NAME: "ci",
        LABELS: "linux,x64",
        RUNNER_GROUP: "default",
        EPHEMERAL: "true",
        RUNNER_WORKDIR: "/runner-work",
        DOCKER_HOST: "tcp://dind:2375",
        FOO: "bar",
      });
      expect(e1).not.toHaveProperty("RUNNER_SCOPE");
      expect(env(c.runner(2)).RUNNER_NAME).toBe("ci-2"); // nome único no GitHub por instância
      const binds = c.runner(1)!.HostConfig.Binds as string[];
      expect(binds.some((b) => b.includes("docker.sock"))).toBe(false);
      expect(c.runner(1)!.HostConfig.Privileged).toBeUndefined();
      expect(c.runner(1)!.HostConfig).toMatchObject({
        Memory: 1024 * 1024 * 1024,
        MemorySwap: 1024 * 1024 * 1024,
        NanoCpus: 1.5e9,
        PidsLimit: 2048,
        Init: true,
      });
    });

    test("nome repetido no mesmo tenant: 409 no campo name", async () => {
      const r = await call(runnersRoute.POST, { method: "POST", token: operator, body: config({ scale: 1 }) });
      expect(r.status).toBe(409);
      expect(r.body.fields).toEqual({ name: "Nome já usado" });
    });

    test("quota de instâncias: mostra quantas restam", async () => {
      const r = await call(runnersRoute.POST, {
        method: "POST",
        token: operator,
        body: config({ name: "org-runner", scale: 3 }),
      });
      expect(r.status).toBe(422);
      expect(r.body.error).toBe("Limite de 4 instância(s) atingido neste tenant");
      expect(r.body.fields).toEqual({ scale: "Restam 2 instância(s) disponíveis" });
    });

    test("duas criações simultâneas respeitam a capacidade agregada de todos os tenants", async () => {
      const previous = process.env.RUNNER_HOST_CPU_BUDGET;
      process.env.RUNNER_HOST_CPU_BUDGET = "10"; // fixture: 6 já reservados pelo ci, só cabe mais um slot DinD de 4 CPUs
      const candidates = ["capacity-a", "capacity-b"];
      try {
        const result = await Promise.all(
          candidates.map((name) =>
            call(runnersRoute.POST, {
              method: "POST",
              token: other.ownerToken,
              body: config({ name, scale: 1, runnerName: name }),
            }),
          ),
        );
        expect(result.map((r) => r.status).sort()).toEqual([201, 422]);
        expect(result.find((r) => r.status === 422)?.body.error).toContain("Capacidade");
      } finally {
        if (previous === undefined) delete process.env.RUNNER_HOST_CPU_BUDGET;
        else process.env.RUNNER_HOST_CPU_BUDGET = previous;
        for (const name of candidates)
          await call(runnerRoute.DELETE, { method: "DELETE", token: other.ownerToken, params: { name } });
      }
    });

    test("runner shell não cria daemon nem anuncia o label docker", async () => {
      const r = await call(runnersRoute.POST, {
        method: "POST",
        token: other.ownerToken,
        body: config({
          name: "shell-only",
          runnerName: "shell-only",
          docker: "none",
          labels: "shell,linux,x64",
          scale: 1,
        }),
      });
      expect(r.status).toBe(201);
      try {
        const c = await containers("shell-only");
        expect(c.all).toHaveLength(1);
        expect(c.dind(1)).toBeUndefined();
        expect(env(c.runner(1))).not.toHaveProperty("DOCKER_HOST");
        expect(env(c.runner(1)).LABELS).toBe("shell,linux,x64");
      } finally {
        await call(runnerRoute.DELETE, { method: "DELETE", token: other.ownerToken, params: { name: "shell-only" } });
      }
    });

    test("runner de organização (owner cria), com RUNNER_SCOPE=org", async () => {
      const r = await call(runnersRoute.POST, {
        method: "POST",
        token: acme.ownerToken,
        body: { name: "org-runner", scope: "org", orgName: "acme", accessToken: "ghp_org", restartPolicy: "no" },
      });
      expect(r.status).toBe(201);
      const c = await containers("org-runner");
      expect(env(c.runner(1))).toMatchObject({ RUNNER_SCOPE: "org", ORG_NAME: "acme", RUNNER_NAME: "org-runner" });
      expect(env(c.runner(1))).not.toHaveProperty("EPHEMERAL");
      expect(c.runner(1)!.HostConfig.RestartPolicy).toEqual({ Name: "" });
    });

    test("quota de runners: 422", async () => {
      const r = await call(runnersRoute.POST, {
        method: "POST",
        token: operator,
        body: config({ name: "terceiro", scale: 1 }),
      });
      expect(r.status).toBe(422);
      expect(r.body.error).toBe("Limite de 2 runner(s) atingido neste tenant");
    });
  });

  describe("ver", () => {
    test("lista em ordem alfabética e o uso da quota é atualizado", async () => {
      const list = await call(runnersRoute.GET, { token: viewer });
      expect(list.body.map((r: { name: string }) => r.name)).toEqual(["ci", "org-runner"]);
      const meta = await call(metaRoute.GET, { token: viewer });
      expect(meta.body.quota.usage).toEqual({ runners: 2, instances: 3 });
    });

    test("runner inexistente: 404", async () => {
      const r = await call(runnerRoute.GET, { token: viewer, params: { name: "nao-existe" } });
      expect(r.status).toBe(404);
      expect(r.body.error).toBe("Runner não encontrado");
    });

    test("logs do runner (leitor pode ver), por instância e com tail", async () => {
      const r = await call(runnerLogsRoute.GET, {
        token: viewer,
        path: "/api/runners/ci/logs?instance=2&tail=1",
        params: { name: "ci" },
      });
      expect(r.status).toBe(200);
      expect(r.body.logs).toBe("2026-01-01T00:00:00Z Listening for Jobs\n");

      const def = await call(runnerLogsRoute.GET, {
        token: viewer,
        path: "/api/runners/ci/logs",
        params: { name: "ci" },
      });
      // os logs são sempre do runner (instância 1 por padrão), nunca do dind
      const c = await containers("ci");
      expect(def.body.logs).toContain(`runner ${c.runner(1)!.Name} configurado`);
    });

    test("logs de instância inexistente: 404", async () => {
      const r = await call(runnerLogsRoute.GET, {
        token: viewer,
        path: "/api/runners/ci/logs?instance=9",
        params: { name: "ci" },
      });
      expect(r.status).toBe(404);
      expect(r.body.error).toBe("Instância 9 não encontrada");
    });

    test("outro tenant não enxerga os runners daqui", async () => {
      expect((await call(runnersRoute.GET, { token: other.ownerToken })).body).toEqual([]);
      expect((await call(runnerRoute.GET, { token: other.ownerToken, params: { name: "ci" } })).status).toBe(404);
      expect(
        (
          await call(runnerLogsRoute.GET, {
            token: other.ownerToken,
            path: "/api/runners/ci/logs",
            params: { name: "ci" },
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await call(runnerActionRoute.POST, {
            method: "POST",
            token: other.ownerToken,
            params: { name: "ci", action: "stop" },
          })
        ).status,
      ).toBe(404);
    });
  });

  describe("ações (iniciar, parar, pausar, retomar, reiniciar)", () => {
    const act = (action: string, token = operator) =>
      call(runnerActionRoute.POST, { method: "POST", token, params: { name: "ci", action } });

    test("leitor não executa ações (403)", async () => {
      expect((await act("stop", viewer)).status).toBe(403);
    });

    test("ação desconhecida: 422", async () => {
      const r = await act("explodir");
      expect(r.status).toBe(422);
      expect(r.body.error).toBe("Ação desconhecida: explodir");
    });

    test("pausar: runner e dind pausados", async () => {
      const r = await act("pause");
      expect(r.status).toBe(200);
      expect(r.body.state).toBe("paused");
      expect((await containers("ci")).all.every((x) => x.State === "paused")).toBe(true);
    });

    test("retomar", async () => {
      expect((await act("unpause")).body.state).toBe("running");
      expect((await containers("ci")).all.every((x) => x.State === "running")).toBe(true);
    });

    test("parar (gracioso): runner e dind parados", async () => {
      const r = await act("stop");
      expect(r.body.state).toBe("stopped");
      expect((await containers("ci")).all.every((x) => x.State === "exited")).toBe(true);
    });

    test("parar de novo não dá erro (idempotente)", async () => {
      expect((await act("stop")).status).toBe(200);
    });

    test("iniciar", async () => {
      const r = await act("start");
      expect(r.body.state).toBe("running");
      expect((await containers("ci")).all.every((x) => x.State === "running")).toBe(true);
    });

    test("reiniciar", async () => {
      const before = fakeDocker.calls.filter((c) => c.endsWith("/restart")).length;
      const r = await act("restart");
      expect(r.status).toBe(200);
      expect(r.body.state).toBe("running");
      expect(fakeDocker.calls.filter((c) => c.endsWith("/restart")).length - before).toBe(2); // um por instância
    });

    test("pausar com uma instância parada: estado 'partial' e só a que roda é pausada", async () => {
      const c = await containers("ci");
      c.runner(2)!.State = "exited";
      const r = await act("pause");
      expect(r.body.state).toBe("partial");
      expect(c.runner(1)!.State).toBe("paused");
      expect(c.runner(2)!.State).toBe("exited");
      await act("unpause");
    });

    test("iniciar reconcilia: recria instância removida por fora do painel", async () => {
      const c = await containers("ci");
      fakeDocker.containers.delete(c.runner(2)!.Id);
      const before = await call(runnerRoute.GET, { token: viewer, params: { name: "ci" } });
      expect(before.body.instances[1]).toMatchObject({ state: "missing", status: "ausente" });

      const r = await act("start");
      expect(r.body.state).toBe("running");
      expect((await containers("ci")).runner(2)?.State).toBe("running");
    });
  });

  describe("editar", () => {
    const put = (body: Record<string, unknown>, token = operator, name = "ci") =>
      call(runnerRoute.PUT, { method: "PUT", token, params: { name }, body });

    test("leitor não edita (403)", async () => {
      expect((await put(config(), viewer)).status).toBe(403);
    });

    test("não permite renomear", async () => {
      const r = await put(config({ name: "renomeado" }));
      expect(r.status).toBe(422);
      expect(r.body.error).toBe("O nome não pode ser alterado; crie um novo runner.");
    });

    test("aumentar a escala além da quota: 422 e nada muda", async () => {
      const r = await put(config({ scale: 4, accessToken: "" }));
      expect(r.status).toBe(422);
      expect(r.body.fields).toEqual({ scale: "Restam 1 instância(s) disponíveis" });
      expect((await containers("ci")).all).toHaveLength(4);
    });

    test("redução não interrompe instância busy nem altera a escala registrada", async () => {
      fakeGithub.reset();
      fakeGithub.runners = [{ name: "ci-2", status: "online", busy: true }];
      const before = (await containers("ci")).all.map((c) => c.Id).sort();
      try {
        const r = await put(config({ scale: 1, accessToken: "" }));
        expect(r.status).toBe(409);
        expect((await containers("ci")).all.map((c) => c.Id).sort()).toEqual(before);
        expect((await db()`select scale from runners where name = 'ci'`)[0].scale).toBe(2);
      } finally {
        fakeGithub.reset();
      }
    });

    test("só a escala mudou: remove a instância extra sem recriar as outras", async () => {
      const before = await containers("ci");
      const keep = { runner: before.runner(1)!.Id, dind: before.dind(1)!.Id };
      const short = before.id.slice(0, 8);

      const r = await put(config({ scale: 1, accessToken: "" }));
      expect(r.status).toBe(200);
      expect(r.body.instances).toHaveLength(1);

      const after = await containers("ci");
      expect(after.all).toHaveLength(2);
      expect(after.runner(1)!.Id).toBe(keep.runner);
      expect(after.dind(1)!.Id).toBe(keep.dind);
      expect(fakeDocker.networks.has(`gh-net-${short}-2`)).toBe(false);
      expect(fakeDocker.volumes.has(`gh-work-${short}-2`)).toBe(false);
    });

    test("aumentar a escala cria a nova instância já ligada", async () => {
      const r = await put(config({ scale: 2, accessToken: "" }));
      expect(r.body.instances.map((i: { state: string }) => i.state)).toEqual(["running", "running"]);
    });

    test("config mudou sem token novo: recria os runners (rolling) mantendo o token atual; dind fica", async () => {
      const before = await containers("ci");
      const old = { r1: before.runner(1)!.Id, d1: before.dind(1)!.Id };

      const r = await put(config({ labels: "gpu", extraEnv: [], accessToken: "" }));
      expect(r.status).toBe(200);
      expect(r.body.config.labels).toBe("gpu");

      const after = await containers("ci");
      expect(after.runner(1)!.Id).not.toBe(old.r1);
      expect(after.dind(1)!.Id).toBe(old.d1);
      expect(after.runner(1)!.State).toBe("running");
      expect(env(after.runner(1))).toMatchObject({ LABELS: "gpu", ACCESS_TOKEN: "ghp_token_original" });
      expect(env(after.runner(1))).not.toHaveProperty("FOO");
      expect(after.all).toHaveLength(4); // os antigos (renomeados) foram removidos
    });

    test("salvar sem mudanças não recria nada", async () => {
      const ids = (await containers("ci")).all.map((c) => c.Id).sort();
      await put(config({ labels: "gpu", extraEnv: [], accessToken: "" }));
      expect((await containers("ci")).all.map((c) => c.Id).sort()).toEqual(ids);
    });

    test("token novo: recria com o novo token", async () => {
      await put(config({ labels: "gpu", extraEnv: [], accessToken: "ghp_token_novo" }));
      expect(env((await containers("ci")).runner(2)).ACCESS_TOKEN).toBe("ghp_token_novo");
    });

    test("editar um runner parado não o liga", async () => {
      await call(runnerActionRoute.POST, { method: "POST", token: operator, params: { name: "ci", action: "stop" } });
      const r = await put(config({ labels: "parado", extraEnv: [], accessToken: "" }));
      // recriado com a nova config, mas não iniciado
      expect(r.body.state).toBe("created");
      const runners = (await containers("ci")).all.filter((c) => c.Labels[L.role] === "runner");
      expect(runners.every((c) => c.State === "exited" || c.State === "created")).toBe(true);
    });

    test("se o Docker falhar na recriação, devolve o container antigo (rollback)", async () => {
      await call(runnerActionRoute.POST, { method: "POST", token: operator, params: { name: "ci", action: "start" } });
      const before = await containers("ci");
      const oldId = before.runner(1)!.Id;
      const oldName = before.runner(1)!.Name;
      fakeDocker.failNext("POST", /^\/containers\/create$/, 500, "disco cheio");

      const r = await put(config({ labels: "vai-falhar", extraEnv: [], accessToken: "" }));
      expect(r.status).toBe(503);
      expect(r.body.error).toBe("disco cheio");
      const restored = fakeDocker.containers.get(oldId)!;
      expect(restored.Name).toBe(oldName);
      expect(restored.State).toBe("running");
    });
  });

  describe("falhas na criação", () => {
    test("Docker falha ao criar: desfaz tudo (sem linha no banco, sem containers/redes)", async () => {
      await call(runnerRoute.DELETE, { method: "DELETE", token: operator, params: { name: "org-runner" } });
      const netsBefore = fakeDocker.networks.size;
      const containersBefore = fakeDocker.containers.size;
      fakeDocker.failNext("POST", /^\/containers\/create$/, 500, "sem espaço");

      const r = await call(runnersRoute.POST, {
        method: "POST",
        token: operator,
        body: config({ name: "falho", scale: 1 }),
      });
      expect(r.status).toBe(503);
      expect((await db()`select 1 from runners where name = 'falho'`).length).toBe(0);
      expect(fakeDocker.networks.size).toBe(netsBefore);
      expect(fakeDocker.containers.size).toBe(containersBefore);
    });

    test("imagem que não baixa: erro claro e nada criado", async () => {
      fakeDocker.images.delete(RUNNER_IMAGE);
      fakeDocker.brokenImages.add(RUNNER_IMAGE);
      try {
        const r = await call(runnersRoute.POST, {
          method: "POST",
          token: operator,
          body: config({ name: "sem-imagem", scale: 1 }),
        });
        expect(r.status).toBe(503);
        expect(r.body.error).toContain("Falha ao baixar a imagem");
        expect((await db()`select 1 from runners where name = 'sem-imagem'`).length).toBe(0);
      } finally {
        fakeDocker.brokenImages.clear();
        fakeDocker.images.add(RUNNER_IMAGE);
      }
    });

    test("Docker com erro: 503 na listagem", async () => {
      fakeDocker.failNext("GET", /^\/containers\/json$/, 500, "daemon parado");
      const r = await call(runnersRoute.GET, { token: viewer });
      expect(r.status).toBe(503);
      expect(r.body.error).toBe("daemon parado");
    });
  });

  describe("excluir", () => {
    test("leitor não exclui (403)", async () => {
      expect((await call(runnerRoute.DELETE, { method: "DELETE", token: viewer, params: { name: "ci" } })).status).toBe(
        403,
      );
    });

    test("operador exclui: containers, redes e volumes somem e a quota é liberada", async () => {
      const id = await runnerId("ci");
      const short = id.slice(0, 8);
      const r = await call(runnerRoute.DELETE, { method: "DELETE", token: operator, params: { name: "ci" } });
      expect(r.status).toBe(204);
      expect(fakeDocker.byLabel({ [L.runner]: id })).toEqual([]);
      expect([...fakeDocker.networks.keys()].some((n) => n.includes(short))).toBe(false);
      expect([...fakeDocker.volumes.keys()].some((n) => n.includes(short))).toBe(false);
      expect((await call(metaRoute.GET, { token: viewer })).body.quota.usage).toEqual({ runners: 0, instances: 0 });
    });

    test("excluir de novo: 404", async () => {
      expect(
        (await call(runnerRoute.DELETE, { method: "DELETE", token: operator, params: { name: "ci" } })).status,
      ).toBe(404);
    });
  });

  test("tudo o que foi feito aparece na atividade do tenant", async () => {
    const r = await call(teamRoute.GET, { token: acme.ownerToken });
    const actions = new Set(r.body.audit.map((a: { action: string }) => a.action));
    for (const a of [
      "runner.create",
      "runner.update",
      "runner.delete",
      "runner.stop",
      "runner.start",
      "runner.pause",
      "runner.unpause",
      "runner.restart",
    ])
      expect(actions.has(a)).toBe(true);
  });
});
