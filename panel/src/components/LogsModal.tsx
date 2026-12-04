"use client";

import { useEffect, useRef, useState } from "react";
import type { RunnerView } from "@/lib/schema";
import { useEventStream } from "@/lib/useEventStream";

/** O follow pode rodar por horas: guarda só o fim do texto para a aba não crescer sem limite. */
const MAX_CHARS = 512 * 1024;
function keepTail(text: string) {
  if (text.length <= MAX_CHARS) return text;
  const cut = text.indexOf("\n", text.length - MAX_CHARS);
  return text.slice(cut === -1 ? text.length - MAX_CHARS : cut + 1);
}

const STATE_LABEL: Record<string, string> = {
  stopped: "container parado — aguardando ser ligado",
  paused: "container pausado",
  restarting: "reiniciando…",
  created: "container criado, ainda não ligado",
  missing: "instância sem container",
  dead: "container com erro",
};

export function LogsModal({
  runner,
  initialInstance,
  onClose,
}: {
  runner: RunnerView;
  initialInstance: number;
  onClose: () => void;
}) {
  const [instance, setInstance] = useState(initialInstance);
  const [logs, setLogs] = useState("");
  const [state, setState] = useState("");
  const [error, setError] = useState("");
  const [follow, setFollow] = useState(true);
  const box = useRef<HTMLPreElement>(null);

  // Tempo real via SSE: `docker logs --follow` no servidor; só o texto novo trafega.
  useEventStream(`/api/runners/${encodeURIComponent(runner.name)}/logs/stream?tail=500&instance=${instance}`, {
    events: {
      state: (d) => setState((d as { state: string }).state),
      reset: () => {
        setLogs("");
        setError("");
      },
      append: (d) => setLogs((prev) => keepTail(prev + (d as { text: string }).text)),
    },
    onError: setError,
  });

  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [logs, follow]);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4" onClick={onClose}>
      <div
        className="flex h-[80vh] w-full max-w-4xl flex-col rounded-xl border border-zinc-800 bg-zinc-950"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-4 py-3">
          <h2 className="font-medium">
            Logs · {runner.name}
            {STATE_LABEL[state] && (
              <span className="ml-2 text-xs font-normal text-amber-400">{STATE_LABEL[state]}</span>
            )}
          </h2>
          <div className="flex flex-wrap items-center gap-3">
            {runner.instances.length > 1 && (
              <select className="input w-auto!" value={instance} onChange={(e) => setInstance(Number(e.target.value))}>
                {runner.instances.map((i) => (
                  <option key={i.index} value={i.index}>
                    Instância #{i.index}
                  </option>
                ))}
              </select>
            )}
            <label className="flex items-center gap-1.5 text-sm text-zinc-400">
              <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> acompanhar
            </label>
            <button className="btn" onClick={onClose}>
              Fechar
            </button>
          </div>
        </div>
        {error && <p className="px-4 pt-3 text-sm text-red-400">{error}</p>}
        <pre
          ref={box}
          className="flex-1 overflow-auto whitespace-pre-wrap break-all p-4 font-mono text-xs leading-relaxed text-zinc-300"
        >
          {logs || "Sem logs ainda."}
        </pre>
      </div>
    </div>
  );
}
