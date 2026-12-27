import { describe, expect, test } from "bun:test";
import {
  capacityExceeded,
  hostBudget,
  parsePidLimit,
  parsePressure,
  pressureExceeded,
  resourceLimits,
  totalAllocation,
} from "@/lib/capacity";

const mib = 1024 * 1024;
describe("capacidade do host e limites dos jobs", () => {
  test("limita RAM, swap, CPU e logs do runner e do daemon", () => {
    expect(resourceLimits({ instanceCpus: 1.5, instanceMemoryMb: 2048 })).toMatchObject({
      Memory: 2048 * mib,
      MemorySwap: 2048 * mib,
      NanoCpus: 1.5e9,
      PidsLimit: 2048,
      Init: true,
      LogConfig: { Type: "json-file", Config: { "max-size": "20m", "max-file": "3" } },
    });
  });
  test("limite de PIDs ajustável e pressão de memória/processos com dados sintéticos", () => {
    expect(parsePidLimit("1024")).toBe(1024);
    expect(() => parsePidLimit("0")).toThrow();
    const sample = parsePressure("MemTotal: 10240000 kB\nMemAvailable: 3072000 kB", "0.2 0.1 0.1 4/400 99", "1000");
    expect(sample).toEqual({ totalMb: 10000, availableMb: 3000, tasks: 400, pidMax: 1000 });
    expect(pressureExceeded(sample!, 2000, {})).toBe("memory");
    expect(pressureExceeded(sample!, 10, { RUNNER_HOST_MAX_TASKS: "350" })).toBe("pids");
    expect(pressureExceeded(sample!, 100, {})).toBeNull();
    expect(parsePressure("invalid", "invalid", "invalid")).toBeNull();
  });
  test("considera runner e DinD, todas as instâncias, inclusive paradas", () => {
    expect(
      totalAllocation([
        { scale: 2, docker: "dind", instanceCpus: 1.5, instanceMemoryMb: 1024 },
        { scale: 3, docker: "none", instanceCpus: 1, instanceMemoryMb: 512 },
      ]),
    ).toEqual({ cpus: 9, memoryMb: 5632 });
  });
  test("reserva margem da capacidade informada pelo Docker; aceita orçamento menor", () => {
    const info = { NCPU: 10, MemTotal: 10000 * mib };
    expect(hostBudget(info, {})).toEqual({ cpus: 8, memoryMb: 8000 });
    expect(hostBudget(info, { RUNNER_HOST_CPU_BUDGET: "6", RUNNER_HOST_MEMORY_BUDGET_MB: "4000" })).toEqual({
      cpus: 6,
      memoryMb: 4000,
    });
    expect(() => hostBudget(info, { RUNNER_HOST_CPU_BUDGET: "NaN" })).toThrow();
    expect(() => hostBudget(info, { RUNNER_HOST_MEMORY_BUDGET_MB: "10001" })).toThrow();
  });
  test("bloqueia crescimento acima de CPU ou RAM, permite reduzir instalação superalocada", () => {
    const budget = { cpus: 8, memoryMb: 8000 };
    expect(capacityExceeded({ cpus: 6, memoryMb: 6000 }, { cpus: 7, memoryMb: 9000 }, budget)).toBe(true);
    expect(capacityExceeded({ cpus: 6, memoryMb: 6000 }, { cpus: 9, memoryMb: 7000 }, budget)).toBe(true);
    expect(capacityExceeded({ cpus: 10, memoryMb: 10000 }, { cpus: 9, memoryMb: 9000 }, budget)).toBe(false);
    expect(capacityExceeded({ cpus: 10, memoryMb: 10000 }, { cpus: 10, memoryMb: 10000 }, budget, true)).toBe(true);
  });
});
