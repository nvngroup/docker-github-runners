/**
 * Server-Sent Events com "polling no servidor": a cada `intervalMs` roda `tick` e envia `event: snapshot`
 * só quando o resultado mudou. O navegador mantém uma conexão só, em vez de várias requisições por ciclo.
 *
 * `tick` devolve null quando a sessão deixou de valer: envia `event: unauthorized` e encerra.
 * Uma falha em `tick` vira `event: fail` com `{ error }` e o stream continua (o próximo sucesso reenvia o snapshot).
 */
export type SseOptions = {
  signal: AbortSignal;
  tick: () => Promise<unknown | null>;
  /** converte a falha na mensagem mostrada ao usuário */
  describeError: (err: unknown) => Promise<string>;
  intervalMs?: number;
  /** comentário periódico para proxies (Cloudflare, nginx) não derrubarem a conexão ociosa */
  heartbeatMs?: number;
};

export const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  // no-transform: a compressão do Next não bufferiza o stream
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
} as const;

export function sseResponse({ signal, tick, describeError, intervalMs = 3000, heartbeatMs = 15_000 }: SseOptions) {
  const enc = new TextEncoder();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let last = "";
      let lastWrite = Date.now();

      const close = () => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        try {
          controller.close();
        } catch {}
      };
      const write = (chunk: string) => {
        if (closed) return;
        controller.enqueue(enc.encode(chunk));
        lastWrite = Date.now();
      };
      const event = (name: string, data: unknown) => write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);

      signal.addEventListener("abort", close, { once: true });
      write("retry: 3000\n\n"); // intervalo de reconexão automática do EventSource

      const loop = async () => {
        if (closed) return;
        try {
          const data = await tick();
          if (data === null) {
            event("unauthorized", {});
            return close();
          }
          const json = JSON.stringify(data);
          if (json !== last) {
            last = json;
            write(`event: snapshot\ndata: ${json}\n\n`);
          } else if (Date.now() - lastWrite >= heartbeatMs) {
            write(": ping\n\n");
          }
        } catch (err) {
          last = ""; // ao voltar, reenvia o snapshot mesmo que igual ao de antes da falha
          event("fail", { error: await describeError(err) });
        }
        if (!closed) timer = setTimeout(loop, intervalMs);
      };
      loop();
    },
    cancel() {
      closed = true;
      clearTimeout(timer);
    },
  });

  return new Response(stream, { headers: SSE_HEADERS });
}
