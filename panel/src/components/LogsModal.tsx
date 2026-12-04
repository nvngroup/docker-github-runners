"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client";
import type { RunnerView } from "@/lib/schema";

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
  const [source, setSource] = useState<"runner" | "dind">("runner");
  const [logs, setLogs] = useState("");
  const [error, setError] = useState("");
  const [follow, setFollow] = useState(true);
  const box = useRef<HTMLPreElement>(null);

  useEffect(() => {
    let alive = true;
    setLogs("");
    async function load() {
      const res = await api<{ logs: string }>(
        "GET",
        `/api/runners/${encodeURIComponent(runner.name)}/logs?tail=500&instance=${instance}&source=${source}`,
      );
      if (!alive) return;
      if (res.ok) {
        setLogs(res.data.logs);
        setError("");
      } else setError(res.error ?? "Falha ao ler logs");
    }
    load();
    const t = setInterval(load, 3000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [runner.name, instance, source]);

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
          <h2 className="font-medium">Logs · {runner.name}</h2>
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
            {runner.config.docker === "dind" && (
              <select className="input w-auto!" value={source} onChange={(e) => setSource(e.target.value as typeof source)}>
                <option value="runner">Runner</option>
                <option value="dind">Docker da instância</option>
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
        <pre ref={box} className="flex-1 overflow-auto whitespace-pre-wrap break-all p-4 font-mono text-xs leading-relaxed text-zinc-300">
          {logs || "Sem logs ainda."}
        </pre>
      </div>
    </div>
  );
}
