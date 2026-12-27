import { readFileSync } from "node:fs";
import { db } from "./db";
import { type CreateContainerBody, docker } from "./docker";
import { HttpError } from "./errors";

const MIB = 1024 * 1024;
const NANO = 1e9;
/** Reserva margem para o painel, o sistema e serviços não administrados. Não é RAM livre medida. */
const DEFAULT_SHARE = 0.8;

export type Resources = { instanceCpus: number; instanceMemoryMb: number };
export type Allocation = Resources & { scale: number; docker: "dind" | "none" };
export type Budget = { cpus: number; memoryMb: number };

export function resourceLimits(
  tenant: Resources,
): Pick<CreateContainerBody["HostConfig"], "Memory" | "MemorySwap" | "NanoCpus" | "PidsLimit" | "Init" | "LogConfig"> {
  const memory = tenant.instanceMemoryMb * MIB;
  return {
    Memory: memory,
    // Mesmo limite de RAM+swap: impede que um job sature o host por swap.
    MemorySwap: memory,
    NanoCpus: Math.round(tenant.instanceCpus * NANO),
    PidsLimit: parsePidLimit(process.env.RUNNER_CONTAINER_PIDS_LIMIT),
    Init: true,
    LogConfig: { Type: "json-file", Config: { "max-size": "20m", "max-file": "3" } },
  };
}

export function parsePidLimit(raw?: string): number {
  const value = raw?.trim() ? Number(raw) : 2048;
  if (!Number.isInteger(value) || value < 128 || value > 131072)
    throw new HttpError(503, "RUNNER_CONTAINER_PIDS_LIMIT deve ser inteiro entre 128 e 131072.");
  return value;
}

export type HostPressure = { availableMb: number; totalMb: number; tasks: number; pidMax: number };

export function parsePressure(meminfo: string, loadavg: string, pidMax: string): HostPressure | null {
  const total = Number(meminfo.match(/^MemTotal:\s+(\d+)\s+kB/m)?.[1]) / 1024;
  const available = Number(meminfo.match(/^MemAvailable:\s+(\d+)\s+kB/m)?.[1]) / 1024;
  const tasks = Number(loadavg.trim().split(/\s+/)[3]?.split("/")[1]);
  const max = Number(pidMax.trim());
  if (
    ![total, available, tasks, max].every(Number.isFinite) ||
    total <= 0 ||
    available < 0 ||
    available > total ||
    tasks < 1 ||
    max < 1
  )
    return null;
  return { totalMb: Math.floor(total), availableMb: Math.floor(available), tasks, pidMax: max };
}

export function pressureExceeded(
  pressure: HostPressure,
  requestedMb: number,
  env: Record<string, string | undefined> = process.env,
): "memory" | "pids" | null {
  const memoryFloor = parseBudget(
    env.RUNNER_HOST_MIN_AVAILABLE_MEMORY_MB,
    Math.max(256, Math.floor(pressure.totalMb * 0.15)),
    pressure.totalMb,
    "RUNNER_HOST_MIN_AVAILABLE_MEMORY_MB",
  );
  const tasksLimit = parseBudget(
    env.RUNNER_HOST_MAX_TASKS,
    Math.floor(pressure.pidMax * 0.8),
    pressure.pidMax,
    "RUNNER_HOST_MAX_TASKS",
  );
  if (pressure.availableMb - memoryFloor < requestedMb) return "memory";
  if (pressure.tasks >= tasksLimit) return "pids";
  return null;
}

/** /proc do Linux pode refletir host ou namespace. Só usa amostra de RAM compatível com o Docker local.
 * Se não for possível medir, o orçamento declarado continua ativo; configuração explícita de pressão falha fechada.
 */
function readLocalPressure(dockerMemory: number): HostPressure | null {
  try {
    const sample = parsePressure(
      readFileSync("/proc/meminfo", "utf8"),
      readFileSync("/proc/loadavg", "utf8"),
      readFileSync("/proc/sys/kernel/pid_max", "utf8"),
    );
    if (!sample || Math.abs(sample.totalMb * MIB - dockerMemory) > dockerMemory * 0.05) return null;
    return sample;
  } catch {
    return null;
  }
}

export function totalAllocation(rows: Allocation[]): Budget {
  return rows.reduce(
    (total, row) => {
      const count = row.scale * (row.docker === "none" ? 1 : 2);
      return { cpus: total.cpus + count * row.instanceCpus, memoryMb: total.memoryMb + count * row.instanceMemoryMb };
    },
    { cpus: 0, memoryMb: 0 },
  );
}

function parseBudget(raw: string | undefined, fallback: number, max: number, key: string): number {
  if (!raw?.trim()) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > max)
    throw new HttpError(503, `Orçamento inválido: configure ${key} abaixo da capacidade do Docker.`);
  return parsed;
}

export function hostBudget(
  info: { NCPU: number; MemTotal: number },
  env: Record<string, string | undefined> = process.env,
): Budget {
  const memoryMb = Math.floor(info.MemTotal / MIB);
  if (!Number.isFinite(info.NCPU) || info.NCPU < 1 || !Number.isFinite(memoryMb) || memoryMb < 256)
    throw new HttpError(503, "O Docker não informou uma capacidade válida.");
  return {
    cpus: parseBudget(
      env.RUNNER_HOST_CPU_BUDGET,
      Math.floor(info.NCPU * DEFAULT_SHARE * 10) / 10,
      info.NCPU,
      "RUNNER_HOST_CPU_BUDGET",
    ),
    memoryMb: parseBudget(
      env.RUNNER_HOST_MEMORY_BUDGET_MB,
      Math.floor(memoryMb * DEFAULT_SHARE),
      memoryMb,
      "RUNNER_HOST_MEMORY_BUDGET_MB",
    ),
  };
}

/** Não impede redução de capacidade de uma instalação antiga já acima do orçamento. */
export function capacityExceeded(current: Budget, projected: Budget, budget: Budget, strict = false): boolean {
  return (
    (projected.cpus > budget.cpus + 1e-9 && (strict || projected.cpus > current.cpus + 1e-9)) ||
    (projected.memoryMb > budget.memoryMb && (strict || projected.memoryMb > current.memoryMb))
  );
}

type Reserved = Allocation & { id: string; tenantId: string };
async function allocations(): Promise<Reserved[]> {
  const rows = await db()`select r.id, r.tenant_id, r.scale, r.config->>'docker' as docker,
    t.instance_cpus, t.instance_memory_mb from runners r join tenants t on t.id = r.tenant_id`;
  return rows.map((r) => ({
    id: r.id,
    tenantId: r.tenant_id,
    scale: Number(r.scale),
    docker: r.docker === "none" ? "none" : "dind",
    instanceCpus: Number(r.instance_cpus),
    instanceMemoryMb: Number(r.instance_memory_mb),
  }));
}

async function assertCapacity(rows: Reserved[], projected: Allocation[], strict = false, startingMb = 0) {
  const before = totalAllocation(rows);
  const after = totalAllocation(projected);
  if (!strict && after.cpus <= before.cpus + 1e-9 && after.memoryMb <= before.memoryMb) return;
  const info = await docker.info();
  const budget = hostBudget(info);
  if (capacityExceeded(before, after, budget, strict))
    throw new HttpError(
      422,
      "Capacidade de CPU/memória reservada do host insuficiente. Reduza a escala ou ajuste o orçamento do host.",
      { scale: "Capacidade do host insuficiente" },
    );
  const pressure = readLocalPressure(info.MemTotal);
  if (!pressure) {
    if (process.env.RUNNER_HOST_MIN_AVAILABLE_MEMORY_MB || process.env.RUNNER_HOST_MAX_TASKS)
      throw new HttpError(503, "A pressão do host não pôde ser medida de forma compatível com o Docker.");
    return;
  }
  const exceeded = pressureExceeded(pressure, Math.max(startingMb, after.memoryMb - before.memoryMb, 0));
  if (exceeded)
    throw new HttpError(
      503,
      exceeded === "memory"
        ? "Memória disponível insuficiente no host. Não foram iniciadas novas instâncias."
        : "Pressão de processos/PIDs no host. Não foram iniciadas novas instâncias.",
    );
}

export async function assertRunnerCapacity(next: Allocation, replaceId?: string) {
  const rows = await allocations();
  await assertCapacity(rows, [...rows.filter((r) => r.id !== replaceId), next]);
}

export async function assertStartCapacity(startingMb = 0) {
  const rows = await allocations();
  await assertCapacity(rows, rows, true, startingMb);
}

export async function assertTenantCapacity(tenantId: string, patch: Partial<Resources>) {
  const rows = await allocations();
  const lowering = rows.some(
    (r) =>
      r.tenantId === tenantId &&
      ((patch.instanceCpus !== undefined && patch.instanceCpus < r.instanceCpus) ||
        (patch.instanceMemoryMb !== undefined && patch.instanceMemoryMb < r.instanceMemoryMb)),
  );
  if (lowering) {
    const containers = await docker.listByLabel(`io.runner-panel.tenant=${tenantId}`);
    if (containers.some((c) => ["running", "paused", "restarting"].includes(c.State)))
      throw new HttpError(409, "Pare os runners do tenant antes de reduzir o limite de CPU/memória por container.");
  }
  await assertCapacity(
    rows,
    rows.map((r) => (r.tenantId === tenantId ? { ...r, ...patch } : r)),
  );
}

// Uma fila no processo evita reservar todas as conexões do pool para aguardar
// o mesmo advisory lock. O lock de sessão também protege outras instâncias do
// painel ligadas ao mesmo Postgres/Docker. Não mantém uma transação DB aberta
// enquanto o Docker trabalha. Não é um agendador de jobs do GitHub.
let capacityTail: Promise<unknown> = Promise.resolve();
const CAPACITY_LOCK = 727275;
export function withCapacityLock<T>(work: () => Promise<T>): Promise<T> {
  const run = capacityTail
    .catch(() => {})
    .then(async () => {
      const sql = await db().reserve();
      let acquired = false;
      try {
        const [result] = await sql`select pg_try_advisory_lock(${CAPACITY_LOCK}) as acquired`;
        acquired = result.acquired === true;
        if (!acquired) throw new HttpError(409, "Outra operação de capacidade está em andamento. Tente novamente.");
        return await work();
      } finally {
        try {
          if (acquired) await sql`select pg_advisory_unlock(${CAPACITY_LOCK})`;
        } finally {
          sql.release();
        }
      }
    });
  capacityTail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}
