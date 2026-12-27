import { assertRunnerCapacity, assertStartCapacity, resourceLimits, withCapacityLock } from "./capacity";
import { decryptSecret, encryptSecret, sha256 } from "./crypto";
import { db } from "./db";
import { type ContainerSummary, type CreateContainerBody, docker } from "./docker";
import { HttpError } from "./errors";
import { type GithubRunner, type GithubTarget, listGithubRunners } from "./github";
import {
  type ContainerState,
  type InstanceView,
  MAX_SCALE,
  normalizeRepoUrl,
  type PublicRunnerConfig,
  type RunnerAction,
  type RunnerActivity,
  type RunnerConfig,
  type RunnerState,
  type RunnerView,
  runnerConfigSchema,
} from "./schema";

/**
 * Modelo:
 *  - O BANCO é a fonte de verdade da configuração (runners, token cifrado, scale, tenant).
 *  - O DOCKER guarda só o estado de execução. Cada instância de um runner é um conjunto isolado:
 *      rede privada  gh-net-<id>-<n>   (nenhum outro tenant alcança)
 *      volume        gh-work-<id>-<n>   (workspace compartilhado runner <-> dind)
 *      dind          gh-dind-<id>-<n>   (daemon Docker próprio, privilegiado, com limites de CPU/RAM)
 *      runner        gh-runner-<id>-<n> (fala com o dind via DOCKER_HOST; NÃO monta o docker.sock do host)
 *  - Labels nos containers ligam tudo de volta ao tenant e ao runner.
 */

const MANAGED = "io.runner-panel.managed";
const L = {
  tenant: "io.runner-panel.tenant",
  runner: "io.runner-panel.runner",
  instance: "io.runner-panel.instance",
  role: "io.runner-panel.role",
  spec: "io.runner-panel.spec",
  legacyConfig: "io.runner-panel.config",
} as const;

const WORKDIR = "/runner-work";
const DIND_PORT = 2375;

/* ------------------------------ configuração da plataforma ------------------------------ */

const dindImage = () => process.env.DIND_IMAGE?.trim() || "docker:dind";

/** Todos os runners usam esta imagem; o tenant não escolhe. */
const RUNNER_IMAGE = "myoung34/github-runner:latest";

/* ------------------------------ tipos internos ------------------------------ */

type Spec = Omit<RunnerConfig, "accessToken" | "scale"> & { image: string };

type RunnerRow = {
  id: string;
  tenant_id: string;
  name: string;
  config: Spec;
  token_enc: string;
  scale: number;
};

type Tenant = {
  id: string;
  name: string;
  maxRunners: number;
  maxInstances: number;
  instanceCpus: number;
  instanceMemoryMb: number;
};

/* ------------------------------ utilidades ------------------------------ */

/** JSON com chaves ordenadas: o jsonb do Postgres não preserva a ordem de inserção. */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, x]) => `${JSON.stringify(k)}:${canon(x)}`)
      .join(",")}}`;
  return JSON.stringify(v);
}

const hash = (v: unknown) => sha256(canon(v)).slice(0, 24);

const short = (id: string) => id.slice(0, 8);
const nameOf = (id: string, i: number) => ({
  runner: `gh-runner-${short(id)}-${i}`,
  dind: `gh-dind-${short(id)}-${i}`,
  net: `gh-net-${short(id)}-${i}`,
  vol: `gh-work-${short(id)}-${i}`,
});

/** Nome da instância no GitHub; único por instância (o --replace do runner derrubaria um de mesmo nome). */
const githubName = (spec: Pick<Spec, "runnerName" | "name">, i: number) => {
  const base = spec.runnerName || spec.name;
  return i === 1 ? base : `${base}-${i}`;
};

const instanceOf = (c: ContainerSummary) => Number(c.Labels[L.instance]) || 1;
const isActive = (s: ContainerState) => s === "running" || s === "paused" || s === "restarting";

function toContainerState(state: string): ContainerState {
  switch (state) {
    case "running":
    case "paused":
    case "restarting":
    case "created":
    case "removing":
    case "dead":
      return state;
    default:
      return "stopped"; // exited
  }
}

/** Roda em paralelo e só falha no fim, depois de tentar todas. */
async function all<T>(items: T[], fn: (item: T) => Promise<unknown>) {
  const results = await Promise.allSettled(items.map(fn));
  const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed) throw failed.reason;
}

/** Serializa operações do mesmo runner (duplo clique, edição durante um start…). */
const locks = new Map<string, Promise<unknown>>();
function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  locks.set(key, run);
  run.finally(() => locks.get(key) === run && locks.delete(key)).catch(() => {});
  return run;
}

/* ------------------------------ banco ------------------------------ */

async function getTenant(id: string): Promise<Tenant> {
  const [t] = await db()`select id, name, max_runners, max_instances, instance_cpus, instance_memory_mb
                         from tenants where id = ${id}`;
  if (!t) throw new HttpError(404, "Tenant não encontrado");
  return {
    id: t.id,
    name: t.name,
    maxRunners: t.max_runners,
    maxInstances: t.max_instances,
    instanceCpus: Number(t.instance_cpus),
    instanceMemoryMb: t.instance_memory_mb,
  };
}

async function requireRow(tenantId: string, name: string): Promise<RunnerRow> {
  const [row] = await db()<RunnerRow[]>`
    select id, tenant_id, name, config, token_enc, scale from runners
    where tenant_id = ${tenantId} and name = ${name}`;
  if (!row) throw new HttpError(404, "Runner não encontrado");
  return row;
}

export async function tenantUsage(tenantId: string) {
  const [u] = await db()`select count(*)::int as runners, coalesce(sum(scale), 0)::int as instances
                         from runners where tenant_id = ${tenantId}`;
  const t = await getTenant(tenantId);
  return {
    limits: {
      maxRunners: t.maxRunners,
      maxInstances: t.maxInstances,
      instanceCpus: t.instanceCpus,
      instanceMemoryMb: t.instanceMemoryMb,
    },
    usage: { runners: u.runners as number, instances: u.instances as number },
  };
}

/** Imagem e Docker-in-Docker são fixos pela plataforma. */
function toSpec(config: RunnerConfig): Spec {
  const { accessToken: _token, scale: _scale, ...spec } = config;
  return { ...spec, image: RUNNER_IMAGE };
}

/* ------------------------------ montagem dos containers ------------------------------ */

function baseLabels(row: RunnerRow, i: number, role: "runner" | "dind"): Record<string, string> {
  return {
    [MANAGED]: "true",
    [L.tenant]: row.tenant_id,
    [L.runner]: row.id,
    [L.instance]: String(i),
    [L.role]: role,
  };
}

const runnerSpecHash = (spec: Spec, token: string, tenant: Tenant) =>
  hash([spec, sha256(token), resourceLimits(tenant)]);
const dindSpecHash = (tenant: Tenant) => hash([dindImage(), resourceLimits(tenant), "init-log-v2"]);

function buildRunner(row: RunnerRow, spec: Spec, token: string, tenant: Tenant, i: number): CreateContainerBody {
  const n = nameOf(row.id, i);
  const env: Record<string, string> = { ACCESS_TOKEN: token };

  // normaliza também configs salvas antes de a validação tratar ".git"
  if (spec.scope === "repo") env.REPO_URL = normalizeRepoUrl(spec.repoUrl!);
  else if (spec.scope === "org") {
    env.RUNNER_SCOPE = "org";
    env.ORG_NAME = spec.orgName!;
  } else {
    env.RUNNER_SCOPE = "ent";
    env.ENTERPRISE_NAME = spec.enterpriseName!;
  }

  // Nome único no GitHub por instância (o --replace do runner derrubaria um de mesmo nome).
  env.RUNNER_NAME = githubName(spec, i);
  if (spec.labels) env.LABELS = spec.labels;
  if (spec.runnerGroup) env.RUNNER_GROUP = spec.runnerGroup;
  if (spec.ephemeral) env.EPHEMERAL = "true";
  env.RUNNER_WORKDIR = WORKDIR;
  if (spec.docker === "dind") env.DOCKER_HOST = `tcp://dind:${DIND_PORT}`;
  for (const { key, value } of spec.extraEnv) env[key] = value;

  return {
    Image: spec.image,
    Env: Object.entries(env).map(([k, v]) => `${k}=${v}`),
    Labels: { ...baseLabels(row, i, "runner"), [L.spec]: runnerSpecHash(spec, token, tenant) },
    HostConfig: {
      ...resourceLimits(tenant),
      Binds: [`${n.vol}:${WORKDIR}`],
      NetworkMode: n.net,
      RestartPolicy: { Name: spec.restartPolicy === "no" ? "" : spec.restartPolicy },
    },
    NetworkingConfig: { EndpointsConfig: { [n.net]: { Aliases: ["runner"] } } },
  };
}

function buildDind(row: RunnerRow, tenant: Tenant, i: number): CreateContainerBody {
  const n = nameOf(row.id, i);
  return {
    Image: dindImage(),
    // sem TLS: o daemon só é alcançável pela rede privada desta instância
    Env: ["DOCKER_TLS_CERTDIR="],
    Cmd: ["--init", "--log-driver=json-file", "--log-opt=max-size=20m", "--log-opt=max-file=3"],
    Labels: { ...baseLabels(row, i, "dind"), [L.spec]: dindSpecHash(tenant) },
    HostConfig: {
      Privileged: true,
      Binds: [`${n.vol}:${WORKDIR}`],
      NetworkMode: n.net,
      ...resourceLimits(tenant),
      RestartPolicy: { Name: "unless-stopped" },
    },
    NetworkingConfig: { EndpointsConfig: { [n.net]: { Aliases: ["dind"] } } },
  };
}

/* ------------------------------ operações por container ------------------------------ */

/** Parada graciosa: é o SIGTERM que faz o runner se desregistrar no GitHub. */
async function stopGracefully(id: string, state: ContainerState, t = 30) {
  if (state === "paused") await docker.unpause(id);
  if (isActive(state)) await docker.stop(id, t);
}

type Found = { runner?: ContainerSummary; dind?: ContainerSummary };

async function foundOf(runnerId: string): Promise<Map<number, Found>> {
  const map = new Map<number, Found>();
  for (const c of await docker.listByLabel(`${L.runner}=${runnerId}`)) {
    const i = instanceOf(c);
    const f = map.get(i) ?? {};
    if (c.Labels[L.role] === "dind") f.dind = c;
    else f.runner = c;
    map.set(i, f);
  }
  return map;
}

/** Recria um container preservando o antigo (renomeado) até o novo existir; faz rollback se falhar. */
async function replaceContainer(old: ContainerSummary, name: string, body: CreateContainerBody, graceful: boolean) {
  const wasActive = isActive(toContainerState(old.State));
  // Nunca deixe dois daemons/containers ativos com os mesmos recursos e nomes.
  await stopGracefully(old.Id, toContainerState(old.State), graceful ? 30 : 10);
  try {
    await docker.rename(old.Id, `${name}-old-${Date.now()}`);
  } catch (err) {
    if (wasActive) await docker.start(old.Id).catch(() => {});
    throw err;
  }
  try {
    const { Id } = await docker.create(name, body);
    if (wasActive) await docker.start(Id);
    await docker.remove(old.Id);
  } catch (err) {
    await docker.remove(name).catch(() => {});
    await docker.rename(old.Id, name).catch(() => {});
    if (wasActive) await docker.start(old.Id).catch(() => {});
    throw err;
  }
}

async function ensureImage(image: string) {
  if (!(await docker.imageExists(image))) await docker.pull(image);
}

async function ensureInstance(
  row: RunnerRow,
  spec: Spec,
  token: string,
  tenant: Tenant,
  i: number,
  found: Found,
  startNew: boolean,
) {
  const n = nameOf(row.id, i);
  const labels = { [MANAGED]: "true", [L.tenant]: row.tenant_id, [L.runner]: row.id };
  await docker.ensureNetwork(n.net, labels);
  await docker.ensureVolume(n.vol, labels);

  // Para o runner antes de trocar o daemon que seus jobs poderiam estar usando.
  const existingRunner = found.runner;
  const runnerActive = existingRunner && isActive(toContainerState(existingRunner.State));
  const changingDind =
    spec.docker === "dind" ? !found.dind || found.dind.Labels[L.spec] !== dindSpecHash(tenant) : Boolean(found.dind);
  if (changingDind && runnerActive && existingRunner)
    await stopGracefully(existingRunner.Id, toContainerState(existingRunner.State));
  try {
    // 1) daemon Docker da instância
    if (spec.docker === "dind") {
      const body = buildDind(row, tenant, i);
      if (!found.dind) {
        const { Id } = await docker.create(n.dind, body);
        if (startNew || runnerActive) await docker.start(Id);
      } else if (found.dind.Labels[L.spec] !== body.Labels[L.spec]) {
        await replaceContainer(found.dind, n.dind, body, false);
        if (runnerActive && !isActive(toContainerState(found.dind.State))) await docker.start(n.dind);
      }
    } else if (found.dind) {
      await docker.remove(found.dind.Id);
    }

    // 2) o runner
    const body = buildRunner(row, spec, token, tenant, i);
    if (!found.runner) {
      const { Id } = await docker.create(n.runner, body);
      if (startNew) await docker.start(Id);
    } else if (found.runner.Labels[L.spec] !== body.Labels[L.spec]) {
      await replaceContainer(found.runner, n.runner, body, true);
    } else if (changingDind && runnerActive) await docker.start(found.runner.Id);
  } catch (err) {
    if (changingDind && runnerActive && existingRunner) await docker.start(existingRunner.Id).catch(() => {});
    throw err;
  }
}

async function removeInstanceResources(runnerId: string, i: number, found?: Found) {
  const n = nameOf(runnerId, i);
  if (found?.runner) {
    await stopGracefully(found.runner.Id, toContainerState(found.runner.State));
    await docker.remove(found.runner.Id);
  }
  if (found?.dind) await docker.remove(found.dind.Id);
  // rede/volume órfãos não devem impedir a exclusão do runner
  await docker.removeNetwork(n.net).catch(() => {});
  await docker.removeVolume(n.vol).catch(() => {});
}

/** Validação de manutenção: checa atividade fresca antes de remover/recriar slots ativos. */
async function assertIdleForChanges(previous: RunnerRow, next: RunnerRow, token: string, tenant: Tenant) {
  const found = await foundOf(previous.id);
  const affected = [...found].filter(
    ([i, f]) =>
      f.runner &&
      isActive(toContainerState(f.runner.State)) &&
      (i > next.scale ||
        f.runner.Labels[L.spec] !== runnerSpecHash(next.config, token, tenant) ||
        (next.config.docker === "dind" ? !f.dind || f.dind.Labels[L.spec] !== dindSpecHash(tenant) : Boolean(f.dind))),
  );
  if (!affected.length) return;
  let status: Map<string, GithubRunner>;
  try {
    status = await listGithubRunners(githubTarget(previous.config), decryptSecret(previous.token_enc), true);
  } catch {
    throw new HttpError(
      409,
      "Não foi possível confirmar a atividade dos runners. Aguarde ou drene-os antes de alterar.",
    );
  }
  if (affected.some(([i]) => status.get(githubName(previous.config, i))?.busy))
    throw new HttpError(
      409,
      "Há um job em execução em uma instância que seria recriada/removida. Aguarde sua conclusão.",
    );
}

/** Leva o Docker ao estado do banco: cria o que falta, recria o que mudou, remove o que sobra. */
async function sync(row: RunnerRow, token: string, tenant: Tenant, startNew: boolean) {
  const spec = row.config;
  await ensureImage(spec.image);
  if (spec.docker === "dind") await ensureImage(dindImage());

  const found = await foundOf(row.id);
  for (const [i, f] of found) if (i > row.scale) await removeInstanceResources(row.id, i, f);
  // sequencial: a recriação é "rolling", as outras instâncias seguem no ar
  for (let i = 1; i <= row.scale; i++) await ensureInstance(row, spec, token, tenant, i, found.get(i) ?? {}, startNew);
}

/** Remove tudo que pertence ao runner (containers, redes, volumes), mesmo se o banco divergir. */
async function destroyResources(runnerId: string) {
  const found = await foundOf(runnerId);
  await all([...found], ([i, f]) => removeInstanceResources(runnerId, i, f));
  for (let i = 1; i <= MAX_SCALE; i++) {
    const n = nameOf(runnerId, i);
    await docker.removeNetwork(n.net).catch(() => {});
    await docker.removeVolume(n.vol).catch(() => {});
  }
}

/* ------------------------------ leitura ------------------------------ */

function githubTarget(spec: Spec): GithubTarget {
  if (spec.scope === "repo") return { scope: "repo", repoUrl: normalizeRepoUrl(spec.repoUrl!) };
  if (spec.scope === "org") return { scope: "org", orgName: spec.orgName! };
  return { scope: "ent", enterpriseName: spec.enterpriseName! };
}

/** Runners do alvo no GitHub; null se não deu para consultar (token sem permissão, GitHub fora…). */
async function githubRunnersOf(row: RunnerRow): Promise<Map<string, GithubRunner> | null> {
  try {
    return await listGithubRunners(githubTarget(row.config), decryptSecret(row.token_enc));
  } catch (e) {
    console.warn(`[runners] status do GitHub indisponível para "${row.name}":`, (e as Error).message);
    return null;
  }
}

/**
 * Container rodando ≠ runner pronto. O GitHub diz se a instância está conectada (online) e se pegou job (busy);
 * rodando mas ainda offline/não registrado = está subindo (config.sh / registro).
 */
function activityOf(gh: GithubRunner | undefined): RunnerActivity {
  if (!gh || gh.status !== "online") return "starting";
  return gh.busy ? "busy" : "idle";
}

async function toView(row: RunnerRow, byInstance: Map<number, Found>): Promise<RunnerView> {
  const instances: InstanceView[] = Array.from({ length: row.scale }, (_, k) => {
    const i = k + 1;
    const c = byInstance.get(i)?.runner;
    return {
      index: i,
      containerName: nameOf(row.id, i).runner,
      state: c ? toContainerState(c.State) : ("missing" as ContainerState),
      status: c?.Status ?? "ausente",
      activity: null,
    };
  });
  // só consulta o GitHub se há algo rodando (o cache em ./github junta as consultas do mesmo alvo)
  if (instances.some((x) => x.state === "running")) {
    const gh = await githubRunnersOf(row);
    if (gh) {
      for (const x of instances) {
        if (x.state === "running") x.activity = activityOf(gh.get(githubName(row.config, x.index)));
      }
    }
  }
  const states = new Set(instances.map((x) => x.state));
  const state: RunnerState = states.size === 1 ? instances[0].state : "partial";
  const config: PublicRunnerConfig = { ...row.config, scale: row.scale };
  return { name: row.name, state, instances, config };
}

function groupByRunner(containers: ContainerSummary[]): Map<string, Map<number, Found>> {
  const out = new Map<string, Map<number, Found>>();
  for (const c of containers) {
    const rid = c.Labels[L.runner];
    if (!rid) continue;
    const m = out.get(rid) ?? new Map<number, Found>();
    const i = instanceOf(c);
    const f = m.get(i) ?? {};
    if (c.Labels[L.role] === "dind") f.dind = c;
    else f.runner = c;
    m.set(i, f);
    out.set(rid, m);
  }
  return out;
}

export async function listRunners(tenantId: string): Promise<RunnerView[]> {
  const rows = await db()<RunnerRow[]>`
    select id, tenant_id, name, config, token_enc, scale from runners
    where tenant_id = ${tenantId} order by name`;
  if (!rows.length) return [];
  const grouped = groupByRunner(await docker.listByLabel(`${L.tenant}=${tenantId}`));
  return Promise.all(rows.map((r) => toView(r, grouped.get(r.id) ?? new Map())));
}

export async function getRunner(tenantId: string, name: string): Promise<RunnerView> {
  const row = await requireRow(tenantId, name);
  return toView(row, await foundOf(row.id));
}

export async function runnerLogs(tenantId: string, name: string, instance: number, tail = 300): Promise<string> {
  const row = await requireRow(tenantId, name);
  const c = (await foundOf(row.id)).get(instance)?.runner;
  if (!c) throw new HttpError(404, `Instância ${instance} não encontrada`);
  return docker.logs(c.Id, tail);
}

/**
 * Container atual da instância (o Id muda quando ela é recriada numa edição) e seu estado.
 * null se a instância não tem container; lança 404 se o runner não existe mais.
 */
export async function runnerInstance(
  tenantId: string,
  name: string,
  instance: number,
): Promise<{ id: string; state: ContainerState } | null> {
  const row = await requireRow(tenantId, name);
  const c = (await foundOf(row.id)).get(instance)?.runner;
  return c ? { id: c.Id, state: toContainerState(c.State) } : null;
}

/* ------------------------------ escrita ------------------------------ */

async function assertQuota(tenantId: string, tenant: Tenant, opts: { newRunner: boolean; instancesDelta: number }) {
  const [u] = await db()`select count(*)::int as runners, coalesce(sum(scale), 0)::int as instances
                         from runners where tenant_id = ${tenantId}`;
  if (opts.newRunner && u.runners + 1 > tenant.maxRunners)
    throw new HttpError(422, `Limite de ${tenant.maxRunners} runner(s) atingido neste tenant`);
  if (opts.instancesDelta > 0 && u.instances + opts.instancesDelta > tenant.maxInstances)
    throw new HttpError(422, `Limite de ${tenant.maxInstances} instância(s) atingido neste tenant`, {
      scale: `Restam ${Math.max(tenant.maxInstances - u.instances, 0)} instância(s) disponíveis`,
    });
}

export async function createRunner(tenantId: string, userId: string | null, config: RunnerConfig): Promise<RunnerView> {
  return withCapacityLock(() => createRunnerLocked(tenantId, userId, config));
}

async function createRunnerLocked(tenantId: string, userId: string | null, config: RunnerConfig): Promise<RunnerView> {
  if (!config.accessToken) throw new HttpError(422, "Informe o token de acesso (PAT)", { accessToken: "Obrigatório" });
  const tenant = await getTenant(tenantId);
  const spec = toSpec(config);

  const sql = db();
  // o nome repetido é o erro mais útil: vem antes da quota
  const [dup] = await sql`select 1 from runners where tenant_id = ${tenantId} and name = ${config.name}`;
  if (dup) throw new HttpError(409, `Já existe um runner chamado "${config.name}"`, { name: "Nome já usado" });
  await assertQuota(tenantId, tenant, { newRunner: true, instancesDelta: config.scale });
  await assertRunnerCapacity({ ...tenant, scale: config.scale, docker: spec.docker });

  let row: RunnerRow;
  try {
    [row] = await sql<RunnerRow[]>`
      insert into runners (tenant_id, name, config, token_enc, scale, created_by)
      values (${tenantId}, ${config.name}, ${sql.json(spec)}, ${encryptSecret(config.accessToken)}, ${config.scale}, ${userId})
      returning id, tenant_id, name, config, token_enc, scale`;
  } catch (err) {
    if ((err as { code?: string }).code === "23505")
      throw new HttpError(409, `Já existe um runner chamado "${config.name}"`, { name: "Nome já usado" });
    throw err;
  }

  try {
    await withLock(row.id, () => sync(row, config.accessToken!, tenant, true));
  } catch (err) {
    await destroyResources(row.id).catch(() => {});
    await sql`delete from runners where id = ${row.id}`;
    throw err;
  }
  return getRunner(tenantId, config.name);
}

/**
 * Atualiza config e/ou scale. Só o scale mudou: cria/remove instâncias sem tocar nas existentes.
 * Config ou token mudou: recria as instâncias uma a uma (rolling).
 */
export async function updateRunner(tenantId: string, name: string, config: RunnerConfig): Promise<RunnerView> {
  return withCapacityLock(() => updateRunnerLocked(tenantId, name, config));
}

async function updateRunnerLocked(tenantId: string, name: string, config: RunnerConfig): Promise<RunnerView> {
  if (config.name !== name) throw new HttpError(422, "O nome não pode ser alterado; crie um novo runner.");
  const row = await requireRow(tenantId, name);
  const tenant = await getTenant(tenantId);

  const token = config.accessToken || decryptSecret(row.token_enc);
  const spec = toSpec(config);
  await assertQuota(tenantId, tenant, { newRunner: false, instancesDelta: config.scale - row.scale });
  await assertRunnerCapacity({ ...tenant, scale: config.scale, docker: spec.docker }, row.id);

  const sql = db();
  const next: RunnerRow = {
    ...row,
    config: spec,
    scale: config.scale,
    token_enc: config.accessToken ? encryptSecret(config.accessToken) : row.token_enc,
  };
  await assertIdleForChanges(row, next, token, tenant);
  await sql`update runners set config = ${sql.json(spec)}, scale = ${next.scale}, token_enc = ${next.token_enc}
            where id = ${row.id}`;

  try {
    await withLock(row.id, async () => {
      const found = await foundOf(row.id);
      const groupActive = [...found.values()].some((f) => f.runner && isActive(toContainerState(f.runner.State)));
      await sync(next, token, tenant, groupActive);
    });
  } catch (err) {
    // Se a redução não terminou, mantenha a reserva antiga; os containers
    // anteriores podem ainda existir. A próxima reconciliação pode tentar novamente.
    const oldCount = row.scale * (row.config.docker === "none" ? 1 : 2);
    const newCount = next.scale * (next.config.docker === "none" ? 1 : 2);
    if (newCount < oldCount)
      await sql`update runners set config = ${sql.json(row.config)}, scale = ${row.scale}, token_enc = ${row.token_enc} where id = ${row.id}`;
    throw err;
  }
  return getRunner(tenantId, name);
}

/** Aplica a ação só nas instâncias em que ela faz sentido; as demais são ignoradas. */
export async function runnerAction(tenantId: string, name: string, action: RunnerAction): Promise<RunnerView> {
  // Parar/pausar não reserva capacidade e deve continuar possível durante uma criação longa.
  if (action !== "start") return runnerActionLocked(tenantId, name, action);
  return withCapacityLock(() => runnerActionLocked(tenantId, name, action));
}

async function runnerActionLocked(tenantId: string, name: string, action: RunnerAction): Promise<RunnerView> {
  const row = await requireRow(tenantId, name);
  await withLock(row.id, async () => {
    if (action === "start") {
      // Verifica também RAM disponível para os containers que sairão de parados/ausentes.
      const tenant = await getTenant(tenantId);
      const before = await foundOf(row.id);
      let starting = 0;
      for (let i = 1; i <= row.scale; i++) {
        const slot = before.get(i);
        if (!slot?.runner || !isActive(toContainerState(slot.runner.State))) starting++;
        if (row.config.docker === "dind" && (!slot?.dind || !isActive(toContainerState(slot.dind.State)))) starting++;
      }
      await assertStartCapacity(starting * tenant.instanceMemoryMb);
      // reconcilia primeiro: recria instâncias ausentes/desatualizadas (ex.: removidas por fora)
      const token = decryptSecret(row.token_enc);
      await assertIdleForChanges(row, row, token, tenant);
      await sync(row, token, tenant, true);
    }
    const found = await foundOf(row.id);
    await all([...found], async ([, f]) => {
      const r = f.runner ? toContainerState(f.runner.State) : null;
      const d = f.dind ? toContainerState(f.dind.State) : null;
      switch (action) {
        case "start":
          if (f.dind && d === "paused") await docker.unpause(f.dind.Id);
          else if (f.dind && d && !isActive(d)) await docker.start(f.dind.Id);
          if (f.runner && r === "paused") await docker.unpause(f.runner.Id);
          else if (f.runner && r && !isActive(r)) await docker.start(f.runner.Id);
          break;
        case "stop":
          if (f.runner && r) await stopGracefully(f.runner.Id, r);
          if (f.dind && d) await stopGracefully(f.dind.Id, d, 10);
          break;
        case "restart":
          if (f.dind && d && !isActive(d)) await docker.start(f.dind.Id);
          if (f.runner && r) {
            if (r === "paused") await docker.unpause(f.runner.Id);
            if (isActive(r)) await docker.restart(f.runner.Id);
          }
          break;
        case "pause":
          if (f.runner && r === "running") await docker.pause(f.runner.Id);
          if (f.dind && d === "running") await docker.pause(f.dind.Id);
          break;
        case "unpause":
          if (f.dind && d === "paused") await docker.unpause(f.dind.Id);
          if (f.runner && r === "paused") await docker.unpause(f.runner.Id);
          break;
      }
    });
  });
  return getRunner(tenantId, name);
}

export async function deleteRunner(tenantId: string, name: string): Promise<void> {
  return withCapacityLock(() => deleteRunnerLocked(tenantId, name));
}

async function deleteRunnerLocked(tenantId: string, name: string): Promise<void> {
  const row = await requireRow(tenantId, name);
  await withLock(row.id, () => destroyResources(row.id));
  await db()`delete from runners where id = ${row.id}`;
}

/* ------------------------------ operações por tenant (admin) ------------------------------ */

export async function stopTenantRunners(tenantId: string) {
  const rows = await db()<
    RunnerRow[]
  >`select id, tenant_id, name, config, token_enc, scale from runners where tenant_id = ${tenantId}`;
  await all(rows, (r) => runnerAction(tenantId, r.name, "stop"));
}

export async function destroyTenantRunners(tenantId: string) {
  const rows = await db()<
    RunnerRow[]
  >`select id, tenant_id, name, config, token_enc, scale from runners where tenant_id = ${tenantId}`;
  await all(rows, (r) => withLock(r.id, () => destroyResources(r.id)));
}

export type AdminRunnerView = RunnerView & { tenantId: string; tenantName: string };

export async function listAllRunners(): Promise<AdminRunnerView[]> {
  const rows = await db()<(RunnerRow & { tenant_name: string })[]>`
    select r.id, r.tenant_id, r.name, r.config, r.token_enc, r.scale, t.name as tenant_name
    from runners r join tenants t on t.id = r.tenant_id order by t.name, r.name`;
  if (!rows.length) return [];
  const grouped = groupByRunner(await docker.listByLabel(L.tenant));
  return Promise.all(
    rows.map(async (r) => ({
      ...(await toView(r, grouped.get(r.id) ?? new Map())),
      tenantId: r.tenant_id,
      tenantName: r.tenant_name,
    })),
  );
}

/* ------------------------------ runners "legados" (criados antes do multi-tenant) ------------------------------ */

export type LegacyView = {
  name: string;
  instances: number;
  state: RunnerState;
  scope: string;
  target: string;
  image: string;
};

type LegacyGroup = { name: string; containers: ContainerSummary[]; old: Record<string, unknown> };

async function loadLegacy(): Promise<LegacyGroup[]> {
  const all_ = await docker.listByLabel(`${MANAGED}=true`);
  const groups = new Map<string, LegacyGroup>();
  for (const c of all_) {
    if (c.Labels[L.tenant] || !c.Labels[L.legacyConfig]) continue;
    let old: Record<string, unknown>;
    try {
      old = JSON.parse(c.Labels[L.legacyConfig]);
    } catch {
      continue;
    }
    const name = String(old.name ?? "");
    if (!name) continue;
    const g = groups.get(name) ?? { name, containers: [], old };
    g.containers.push(c);
    groups.set(name, g);
  }
  return [...groups.values()];
}

export async function listLegacy(): Promise<LegacyView[]> {
  return (await loadLegacy()).map((g) => {
    const states = new Set(g.containers.map((c) => toContainerState(c.State)));
    return {
      name: g.name,
      instances: g.containers.length,
      state: states.size === 1 ? [...states][0] : "partial",
      scope: String(g.old.scope ?? ""),
      target: String(g.old.repoUrl ?? g.old.orgName ?? g.old.enterpriseName ?? ""),
      image: String(g.old.image ?? ""),
    };
  });
}

/**
 * Traz um runner antigo (sem tenant) para dentro de um tenant: lê a config e o token dos containers,
 * registra no banco e recria tudo no novo modelo (DinD). Os antigos só são removidos se o novo subir.
 */
export async function adoptLegacy(name: string, tenantId: string, userId: string | null): Promise<RunnerView> {
  return withCapacityLock(() => adoptLegacyLocked(name, tenantId, userId));
}

async function adoptLegacyLocked(name: string, tenantId: string, userId: string | null): Promise<RunnerView> {
  const group = (await loadLegacy()).find((g) => g.name === name);
  if (!group) throw new HttpError(404, "Runner legado não encontrado");

  const first = await docker.inspect(group.containers[0].Id);
  const token = first.Config.Env?.find((e) => e.startsWith("ACCESS_TOKEN="))?.slice("ACCESS_TOKEN=".length);
  if (!token) throw new HttpError(422, "O runner legado não tem ACCESS_TOKEN");

  const parsed = runnerConfigSchema.safeParse({
    ...group.old,
    accessToken: token,
    scale: Math.min(group.containers.length, MAX_SCALE),
  });
  if (!parsed.success) throw new HttpError(422, "Config do runner legado inválida: " + parsed.error.issues[0]?.message);

  const tenant = await getTenant(tenantId);
  const cfg = parsed.data;
  const spec = toSpec(cfg);
  await assertQuota(tenantId, tenant, { newRunner: true, instancesDelta: cfg.scale });
  await assertRunnerCapacity({ ...tenant, scale: cfg.scale, docker: spec.docker });

  const sql = db();
  let row: RunnerRow;
  try {
    [row] = await sql<RunnerRow[]>`
      insert into runners (tenant_id, name, config, token_enc, scale, created_by)
      values (${tenantId}, ${cfg.name}, ${sql.json(spec)}, ${encryptSecret(token)}, ${cfg.scale}, ${userId})
      returning id, tenant_id, name, config, token_enc, scale`;
  } catch (err) {
    if ((err as { code?: string }).code === "23505")
      throw new HttpError(409, `O tenant já tem um runner "${cfg.name}"`);
    throw err;
  }

  // para os antigos (desregistram no GitHub), sobe os novos; se falhar, devolve os antigos
  const wasActive = group.containers.filter((c) => isActive(toContainerState(c.State)));
  try {
    await all(group.containers, (c) => stopGracefully(c.Id, toContainerState(c.State)));
    await withLock(row.id, () => sync(row, token, tenant, true));
  } catch (err) {
    await destroyResources(row.id).catch(() => {});
    await sql`delete from runners where id = ${row.id}`;
    await all(wasActive, (c) => docker.start(c.Id)).catch(() => {});
    throw err;
  }
  await all(group.containers, (c) => docker.remove(c.Id));
  return getRunner(tenantId, cfg.name);
}
