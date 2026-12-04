import { describe, expect, test } from "bun:test";
import { sseResponse } from "@/lib/sse";

type Evt = { event: string; data: unknown } | { comment: string };

/** Lê o stream até `until` devolver true (ou o stream acabar) e devolve os eventos já interpretados. */
async function readEvents(res: Response, until: (evts: Evt[]) => boolean): Promise<Evt[]> {
  if (!res.body) throw new Error("resposta sem corpo");
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  const evts: Evt[] = [];
  let buf = "";
  while (!until(evts)) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    for (let i = buf.indexOf("\n\n"); i !== -1; i = buf.indexOf("\n\n")) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (block.startsWith(":")) evts.push({ comment: block.slice(1).trim() });
      const ev = block.match(/^event: (.+)$/m)?.[1];
      const data = block.match(/^data: (.+)$/m)?.[1];
      if (ev) evts.push({ event: ev, data: data ? JSON.parse(data) : undefined });
    }
  }
  await reader.cancel().catch(() => {});
  return evts;
}

const named = (evts: Evt[]) => evts.filter((e): e is { event: string; data: unknown } => "event" in e);

describe("sseResponse", () => {
  test("cabeçalhos de SSE sem bufferização (compressão/proxy)", () => {
    const ac = new AbortController();
    const res = sseResponse({ signal: ac.signal, tick: async () => ({}), describeError: async () => "" });
    expect(res.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-cache, no-transform");
    ac.abort();
  });

  test("só envia snapshot quando o dado muda", async () => {
    const values = [1, 1, 1, 2, 2, 3];
    let n = 0;
    const ac = new AbortController();
    const res = sseResponse({
      signal: ac.signal,
      intervalMs: 5,
      tick: async () => ({ v: values[Math.min(n++, values.length - 1)] }),
      describeError: async () => "",
    });
    const evts = await readEvents(res, (e) => named(e).length >= 3);
    ac.abort();
    expect(named(evts)).toEqual([
      { event: "snapshot", data: { v: 1 } },
      { event: "snapshot", data: { v: 2 } },
      { event: "snapshot", data: { v: 3 } },
    ]);
  });

  test("falha vira event: fail e o stream segue; ao voltar reenvia o snapshot", async () => {
    let n = 0;
    const ac = new AbortController();
    const res = sseResponse({
      signal: ac.signal,
      intervalMs: 5,
      tick: async () => {
        n++;
        if (n === 2) throw new Error("docker fora");
        return { v: 1 };
      },
      describeError: async (e) => `falhou: ${(e as Error).message}`,
    });
    const evts = await readEvents(res, (e) => named(e).length >= 3);
    ac.abort();
    expect(named(evts)).toEqual([
      { event: "snapshot", data: { v: 1 } },
      { event: "fail", data: { error: "falhou: docker fora" } },
      { event: "snapshot", data: { v: 1 } },
    ]);
  });

  test("sessão inválida (tick = null): event: unauthorized e encerra", async () => {
    let n = 0;
    const res = sseResponse({
      signal: new AbortController().signal,
      intervalMs: 5,
      tick: async () => (n++ === 0 ? { v: 1 } : null),
      describeError: async () => "",
    });
    const evts = await readEvents(res, () => false); // até o servidor fechar
    expect(named(evts).map((e) => e.event)).toEqual(["snapshot", "unauthorized"]);
  });

  test("heartbeat quando nada muda", async () => {
    const ac = new AbortController();
    const res = sseResponse({
      signal: ac.signal,
      intervalMs: 5,
      heartbeatMs: 10,
      tick: async () => ({ v: 1 }),
      describeError: async () => "",
    });
    const evts = await readEvents(res, (e) => e.some((x) => "comment" in x && x.comment === "ping"));
    ac.abort();
    expect(evts.some((x) => "comment" in x && x.comment === "ping")).toBe(true);
  });

  test("abortar a requisição para o loop (tick não roda mais)", async () => {
    let n = 0;
    const ac = new AbortController();
    const res = sseResponse({
      signal: ac.signal,
      intervalMs: 5,
      tick: async () => ({ v: n++ }),
      describeError: async () => "",
    });
    await readEvents(res, (e) => named(e).length >= 2);
    ac.abort();
    const at = n;
    await Bun.sleep(40);
    expect(n).toBeLessThanOrEqual(at + 1);
  });
});
