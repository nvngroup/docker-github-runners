/**
 * Server-Sent Events.
 *
 * - `sseChannel`: canal genérico; `run` escreve eventos quando quiser (ex.: logs vindos do Docker em follow).
 * - `sseResponse`: "polling no servidor" sobre o canal; a cada `intervalMs` roda `tick` e envia
 *   `event: snapshot` só quando o resultado mudou.
 */

export const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  // no-transform: a compressão do Next não bufferiza o stream
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
} as const;

export type SseChannel = {
  /** abortado quando o cliente desconecta ou o canal é fechado */
  signal: AbortSignal;
  readonly closed: boolean;
  send(event: string, data: unknown): void;
  close(): void;
};

export type SseChannelOptions = {
  signal: AbortSignal;
  /** comentário periódico para proxies (Cloudflare, nginx) não derrubarem a conexão ociosa */
  heartbeatMs?: number;
  /** intervalo de reconexão automática do EventSource */
  retryMs?: number;
};

/** Abre o canal e roda `run`; quando `run` termina (ou lança), o canal fecha. */
export function sseChannel(
  { signal, heartbeatMs = 15_000, retryMs = 3000 }: SseChannelOptions,
  run: (ch: SseChannel) => Promise<void>,
  onError?: (err: unknown, ch: SseChannel) => Promise<void> | void,
): Response {
  const enc = new TextEncoder();
  const ac = new AbortController();
  let closed = false;
  let lastWrite = Date.now();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let beat: ReturnType<typeof setInterval> | undefined;

  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(beat);
    signal.removeEventListener("abort", close);
    ac.abort();
    try {
      controller.close();
    } catch {}
  };
  const write = (chunk: string) => {
    if (closed) return;
    try {
      controller.enqueue(enc.encode(chunk));
      lastWrite = Date.now();
    } catch {
      close();
    }
  };
  const ch: SseChannel = {
    signal: ac.signal,
    get closed() {
      return closed;
    },
    send: (event, data) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
    close,
  };

  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      if (signal.aborted) return close();
      signal.addEventListener("abort", close, { once: true });
      write(`retry: ${retryMs}\n\n`);
      beat = setInterval(
        () => Date.now() - lastWrite >= heartbeatMs && write(": ping\n\n"),
        Math.min(heartbeatMs, 5000),
      );
      run(ch)
        .catch(async (err) => {
          if (!closed) await onError?.(err, ch);
        })
        .finally(close);
    },
    cancel: close,
  });

  return new Response(stream, { headers: SSE_HEADERS });
}

/** Espera `ms` ou até o canal fechar (o que vier primeiro). */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

export type SseOptions = {
  signal: AbortSignal;
  /** devolve null quando a sessão deixou de valer: envia `event: unauthorized` e encerra */
  tick: () => Promise<unknown | null>;
  /** converte a falha na mensagem mostrada ao usuário (`event: fail` com `{ error }`; o stream continua) */
  describeError: (err: unknown) => Promise<string>;
  intervalMs?: number;
  heartbeatMs?: number;
};

export function sseResponse({ signal, tick, describeError, intervalMs = 3000, heartbeatMs }: SseOptions) {
  return sseChannel({ signal, heartbeatMs }, async (ch) => {
    let last = "";
    while (!ch.closed) {
      try {
        const data = await tick();
        if (data === null) {
          ch.send("unauthorized", {});
          return;
        }
        const json = JSON.stringify(data);
        if (json !== last) {
          last = json;
          ch.send("snapshot", data);
        }
      } catch (err) {
        last = ""; // ao voltar, reenvia o snapshot mesmo que igual ao de antes da falha
        ch.send("fail", { error: await describeError(err) });
      }
      await sleep(intervalMs, ch.signal);
    }
  });
}
