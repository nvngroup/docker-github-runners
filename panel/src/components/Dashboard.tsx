"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/client";
import { canWriteRunners } from "@/lib/permissions";
import type {
  ContainerState,
  InstanceView,
  Role,
  RunnerAction,
  RunnerActivity,
  RunnerState,
  RunnerView,
} from "@/lib/schema";
import { LogsModal } from "./LogsModal";
import { RunnerForm } from "./RunnerForm";
import { ErrorBox } from "./ui";

type DotStyle = { label: string; dot: string };

// vermelho: parado · amarelo: reiniciando/ligando · verde: idle · azul: executando job
const RED = "bg-red-500";
const YELLOW = "bg-yellow-400";
const GREEN = "bg-emerald-500";
const BLUE = "bg-blue-500";

/** Estado do container no Docker. "running" sem atividade conhecida (GitHub indisponível) fica verde. */
export const STATE_STYLE: Record<RunnerState | ContainerState, DotStyle> = {
  running: { label: "Rodando", dot: GREEN },
  paused: { label: "Pausado", dot: "bg-zinc-400" },
  partial: { label: "Parcial", dot: YELLOW },
  stopped: { label: "Parado", dot: RED },
  restarting: { label: "Reiniciando", dot: `${YELLOW} animate-pulse` },
  created: { label: "Criado", dot: RED },
  removing: { label: "Removendo", dot: `${RED} animate-pulse` },
  dead: { label: "Com erro", dot: RED },
  missing: { label: "Ausente", dot: RED },
};

/** O que o GitHub diz da instância quando o container está rodando. */
export const ACTIVITY_STYLE: Record<RunnerActivity, DotStyle> = {
  starting: { label: "Ligando", dot: `${YELLOW} animate-pulse` },
  idle: { label: "Idle", dot: GREEN },
  busy: { label: "Executando job", dot: `${BLUE} animate-pulse` },
};

export function instanceStyle(i: InstanceView): DotStyle {
  return i.state === "running" && i.activity ? ACTIVITY_STYLE[i.activity] : STATE_STYLE[i.state];
}

/** Ordem de destaque no indicador do grupo: o que mais interessa ver aparece primeiro. */
const PRIORITY: DotStyle[] = [
  ACTIVITY_STYLE.busy,
  ACTIVITY_STYLE.starting,
  STATE_STYLE.restarting,
  STATE_STYLE.removing,
  ACTIVITY_STYLE.idle,
  STATE_STYLE.running,
  STATE_STYLE.paused,
  STATE_STYLE.dead,
  STATE_STYLE.missing,
  STATE_STYLE.stopped,
  STATE_STYLE.created,
];

/** Indicador do runner (grupo): o estado mais relevante entre as instâncias, com a contagem se não forem todas. */
export function runnerStyle(r: RunnerView): DotStyle {
  const styles = r.instances.map(instanceStyle);
  const top = PRIORITY.find((p) => styles.includes(p));
  if (!top) return STATE_STYLE[r.state];
  const n = styles.filter((s) => s === top).length;
  return n < styles.length ? { ...top, label: `${top.label} (${n}/${styles.length})` } : top;
}

const SCOPE_LABEL = { repo: "Repositório", org: "Organização", ent: "Enterprise" } as const;

export type Meta = {
  maxScale: number;
  quota: {
    limits: { maxRunners: number; maxInstances: number; instanceCpus: number; instanceMemoryMb: number };
    usage: { runners: number; instances: number };
  } | null;
};

function target(r: RunnerView) {
  const c = r.config;
  return c.scope === "repo" ? c.repoUrl?.replace(/^https?:\/\//, "") : c.scope === "org" ? c.orgName : c.enterpriseName;
}

const url = (r: RunnerView) => `/api/runners/${encodeURIComponent(r.name)}`;

export function Dashboard({ role }: { role: Role }) {
  const canWrite = canWriteRunners(role);
  const [runners, setRunners] = useState<RunnerView[] | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [form, setForm] = useState<{ mode: "create" } | { mode: "edit"; runner: RunnerView } | null>(null);
  const [logsFor, setLogsFor] = useState<{ runner: RunnerView; instance: number } | null>(null);
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    const [list, m] = await Promise.all([api<RunnerView[]>("GET", "/api/runners"), api<Meta>("GET", "/api/meta")]);
    if (!mounted.current) return;
    if (m.ok) setMeta(m.data);
    if (list.ok) {
      setRunners(list.data);
      setError("");
    } else {
      setError(list.error ?? "Falha ao listar runners");
      setRunners((prev) => prev ?? []);
    }
  }, []);

  // Tempo real via SSE (/api/stream): o servidor envia { runners, meta } sempre que algo muda.
  useEffect(() => {
    mounted.current = true;
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      es = new EventSource("/api/stream");
      es.addEventListener("snapshot", (e) => {
        const d = JSON.parse((e as MessageEvent<string>).data) as { runners: RunnerView[]; meta: Meta };
        setRunners(d.runners);
        setMeta(d.meta);
        setError("");
      });
      es.addEventListener("fail", (e) => {
        setError((JSON.parse((e as MessageEvent<string>).data) as { error: string }).error);
        setRunners((prev) => prev ?? []);
      });
      es.addEventListener("unauthorized", () => {
        es?.close();
        window.location.href = "/login";
      });
      // Queda de rede: o EventSource reconecta sozinho. CLOSED = o servidor recusou (401, 503…): decide aqui.
      es.onerror = async () => {
        if (es?.readyState !== EventSource.CLOSED || !mounted.current) return;
        const me = await api("GET", "/api/auth/me");
        if (me.status === 401) {
          window.location.href = "/login";
          return;
        }
        if (!mounted.current) return;
        setRunners((prev) => prev ?? []);
        setError("Sem conexão com o servidor. Tentando reconectar…");
        retry = setTimeout(connect, 5000);
      };
    };

    connect();
    return () => {
      mounted.current = false;
      clearTimeout(retry);
      es?.close();
    };
  }, []);

  async function call(name: string, run: () => Promise<{ ok: boolean; error?: string }>) {
    setBusy((b) => ({ ...b, [name]: true }));
    setError("");
    const res = await run();
    if (!res.ok) setError(res.error ?? "Falha");
    await refresh();
    setBusy((b) => ({ ...b, [name]: false }));
  }

  const act = (r: RunnerView, action: RunnerAction) => call(r.name, () => api("POST", `${url(r)}/${action}`));

  const remove = (r: RunnerView) => {
    const what =
      r.instances.length > 1 ? `Os ${r.instances.length} containers serão removidos.` : "O container será removido.";
    if (!confirm(`Excluir o runner "${r.name}"? ${what}`)) return;
    call(r.name, () => api("DELETE", url(r)));
  };

  // Só o scale muda: o PUT sem token mantém o atual e não recria as instâncias existentes.
  const setScale = (r: RunnerView, scale: number) => call(r.name, () => api("PUT", url(r), { ...r.config, scale }));

  const q = meta?.quota;
  const maxScale = meta?.maxScale ?? 5;

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Runners</h1>
          {q && (
            <p className="text-sm text-zinc-400">
              {q.usage.runners}/{q.limits.maxRunners} runners · {q.usage.instances}/{q.limits.maxInstances} instâncias
            </p>
          )}
        </div>
        {canWrite && (
          <button
            className="btn btn-primary"
            disabled={!!q && q.usage.runners >= q.limits.maxRunners}
            title={q && q.usage.runners >= q.limits.maxRunners ? "Limite de runners do plano atingido" : undefined}
            onClick={() => setForm({ mode: "create" })}
          >
            + Novo runner
          </button>
        )}
      </div>

      {error && (
        <div className="mb-4">
          <ErrorBox>{error}</ErrorBox>
        </div>
      )}

      {runners === null ? (
        <p className="text-sm text-zinc-400">Carregando…</p>
      ) : runners.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-700 p-10 text-center text-sm text-zinc-400">
          {canWrite ? (
            <>
              Nenhum runner ainda. Clique em <b>Novo runner</b>, informe o token e o repositório e ele será iniciado.
            </>
          ) : (
            "Nenhum runner neste tenant."
          )}
        </div>
      ) : (
        <ul className="space-y-3">
          {runners.map((r) => {
            const s = runnerStyle(r);
            const b = busy[r.name];
            const count = (...st: ContainerState[]) => r.instances.filter((i) => st.includes(i.state)).length;
            const running = count("running", "restarting");
            const paused = count("paused");
            const stopped = r.instances.length - running - paused;
            const total = r.instances.length;
            const atInstanceLimit = !!q && q.usage.instances >= q.limits.maxInstances;
            return (
              <li key={r.name} className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={`h-2.5 w-2.5 rounded-full ${s.dot}`} />
                      <h2 className="truncate font-medium">{r.name}</h2>
                      <span className="text-xs text-zinc-400">{s.label}</span>
                    </div>
                    <p className="mt-1 truncate text-sm text-zinc-400">
                      {SCOPE_LABEL[r.config.scope]} · {target(r)}
                    </p>
                    {(r.config.labels || r.config.ephemeral) && (
                      <p className="mt-0.5 truncate text-xs text-zinc-500">
                        {[r.config.labels, r.config.ephemeral && "efêmero"].filter(Boolean).join(" · ")}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {canWrite && (
                      <div
                        className="flex items-center gap-1 rounded-md border border-zinc-700 px-1"
                        title={`Instâncias (máx. ${maxScale})`}
                      >
                        <button
                          className="px-2 py-1 text-sm hover:text-emerald-400 disabled:opacity-30"
                          disabled={b || total <= 1}
                          onClick={() => setScale(r, total - 1)}
                          aria-label="Diminuir instâncias"
                        >
                          −
                        </button>
                        <span className="min-w-8 text-center text-sm tabular-nums">×{total}</span>
                        <button
                          className="px-2 py-1 text-sm hover:text-emerald-400 disabled:opacity-30"
                          disabled={b || total >= maxScale || atInstanceLimit}
                          title={atInstanceLimit ? "Limite de instâncias do plano atingido" : undefined}
                          onClick={() => setScale(r, total + 1)}
                          aria-label="Aumentar instâncias"
                        >
                          +
                        </button>
                      </div>
                    )}
                    {canWrite && stopped > 0 && (
                      <button className="btn btn-primary" disabled={b} onClick={() => act(r, "start")}>
                        Iniciar
                      </button>
                    )}
                    {canWrite && paused > 0 && (
                      <button className="btn" disabled={b} onClick={() => act(r, "unpause")}>
                        Retomar
                      </button>
                    )}
                    {canWrite && running > 0 && (
                      <>
                        <button className="btn" disabled={b} onClick={() => act(r, "pause")}>
                          Pausar
                        </button>
                        <button className="btn" disabled={b} onClick={() => act(r, "restart")}>
                          Reiniciar
                        </button>
                      </>
                    )}
                    {canWrite && running + paused > 0 && (
                      <button className="btn" disabled={b} onClick={() => act(r, "stop")}>
                        Parar
                      </button>
                    )}
                    <button
                      className="btn"
                      onClick={() => setLogsFor({ runner: r, instance: r.instances[0]?.index ?? 1 })}
                    >
                      Logs
                    </button>
                    {canWrite && (
                      <>
                        <button className="btn" disabled={b} onClick={() => setForm({ mode: "edit", runner: r })}>
                          Editar
                        </button>
                        <button className="btn btn-danger" disabled={b} onClick={() => remove(r)}>
                          Excluir
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {total > 1 && (
                  <ul className="mt-3 flex flex-wrap gap-2">
                    {r.instances.map((i) => (
                      <li key={i.index}>
                        <button
                          className="flex items-center gap-1.5 rounded-md border border-zinc-800 px-2 py-1 text-xs text-zinc-300 hover:border-zinc-600"
                          title={`${i.containerName} · ${instanceStyle(i).label} — ver logs`}
                          onClick={() => setLogsFor({ runner: r, instance: i.index })}
                        >
                          <span className={`h-2 w-2 rounded-full ${instanceStyle(i).dot}`} />#{i.index}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                {b && (
                  <p className="mt-2 text-xs text-zinc-400">
                    Executando… (a primeira criação baixa as imagens; parar pode levar até 30s enquanto o runner se
                    desregistra)
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {form && meta && (
        <RunnerForm
          runner={form.mode === "edit" ? form.runner : undefined}
          meta={meta}
          onClose={() => setForm(null)}
          onSaved={() => {
            setForm(null);
            refresh();
          }}
        />
      )}
      {logsFor && (
        <LogsModal runner={logsFor.runner} initialInstance={logsFor.instance} onClose={() => setLogsFor(null)} />
      )}
    </div>
  );
}
