import type { NextRequest } from "next/server";
import { tenantChannel } from "@/lib/api";
import { docker } from "@/lib/docker";
import { runnerInstance } from "@/lib/runners";
import { type SseChannel, sleep } from "@/lib/sse";

export const dynamic = "force-dynamic";

const WAIT_MS = 3000;
const FLUSH_MS = 100;
const MAX_EVENT_CHARS = 64_000;

/**
 * Logs de uma instância em tempo real (SSE), via `docker logs --follow`. Eventos:
 * - `state` `{ state }`: estado do container ("running", "stopped", "missing"…)
 * - `reset`: limpe a tela; em seguida vêm as últimas `tail` linhas
 * - `append` `{ text }`: texto novo (agrupado a cada ~100ms)
 * - `fail` `{ error }` / `unauthorized`: ver lib/api.ts
 *
 * Quando o container para ou é recriado (edição, runner efêmero), o follow do Docker termina:
 * a rota espera a instância voltar e recomeça com `reset`.
 */
export const GET = async (req: NextRequest, { params }: { params: Promise<{ name: string }> }) => {
  const { name } = await params;
  const q = req.nextUrl.searchParams;
  const tail = Math.min(Math.max(Number(q.get("tail")) || 500, 1), 2000);
  const instance = Number(q.get("instance")) || 1;

  return tenantChannel(req, "read", async ({ tenantId }, ch) => {
    let shown = ""; // "<id>:<estado>" já exibido de um container parado (não reenvia o mesmo tail)
    while (!ch.closed) {
      const c = await runnerInstance(tenantId, name, instance);
      if (!c) {
        if (shown !== "missing") ch.send("state", { state: "missing" });
        shown = "missing";
        await sleep(WAIT_MS, ch.signal);
        continue;
      }
      const key = `${c.id}:${c.state}`;
      if (c.state !== "running" && key === shown) {
        await sleep(WAIT_MS, ch.signal);
        continue;
      }
      ch.send("state", { state: c.state });
      ch.send("reset", {});
      await follow(c.id, tail, ch);
      shown = key;
      // rodando e o follow acabou: o container está parando/reiniciando; evita girar em falso
      if (c.state === "running") await sleep(1000, ch.signal);
    }
  });
};

/** Repassa o follow do Docker agrupando o texto: menos eventos quando o runner despeja muitas linhas. */
async function follow(id: string, tail: number, ch: SseChannel) {
  let buf = "";
  const flush = () => {
    if (!buf) return;
    ch.send("append", { text: buf });
    buf = "";
  };
  const timer = setInterval(flush, FLUSH_MS);
  try {
    await docker.followLogs(id, tail, ch.signal, (text) => {
      buf += text;
      if (buf.length >= MAX_EVENT_CHARS) flush();
    });
  } finally {
    clearInterval(timer);
    flush();
  }
}
