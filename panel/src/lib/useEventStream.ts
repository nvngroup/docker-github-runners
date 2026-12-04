"use client";

import { useEffect, useRef } from "react";
import { api } from "./client";

export type EventStreamHandlers<T> = {
  /** estado completo, enviado sempre que algo muda no servidor */
  onSnapshot: (data: T) => void;
  /** falha no servidor (ex.: Docker fora) ou sem conexão; o stream segue tentando */
  onError: (message: string) => void;
};

/**
 * Assina um stream SSE do painel (ver lib/sse.ts). Queda de rede: o EventSource reconecta sozinho.
 * Recusa do servidor (401, 503…): 401 leva ao login; o resto tenta de novo a cada 5s.
 * `event: unauthorized` (sessão encerrada no meio do stream) também leva ao login.
 */
export function useEventStream<T>(url: string, handlers: EventStreamHandlers<T>) {
  // handlers mais recentes sem reabrir a conexão a cada render
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    let alive = true;
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const connect = () => {
      es = new EventSource(url);
      es.addEventListener("snapshot", (e) => ref.current.onSnapshot(JSON.parse((e as MessageEvent<string>).data)));
      es.addEventListener("fail", (e) =>
        ref.current.onError((JSON.parse((e as MessageEvent<string>).data) as { error: string }).error),
      );
      es.addEventListener("unauthorized", () => {
        es?.close();
        window.location.href = "/login";
      });
      es.onerror = async () => {
        if (es?.readyState !== EventSource.CLOSED || !alive) return;
        const me = await api("GET", "/api/auth/me").catch(() => null); // 401: o api() já leva ao login
        if (me?.status === 401 || !alive) return;
        ref.current.onError("Sem conexão com o servidor. Tentando reconectar…");
        retry = setTimeout(connect, 5000);
      };
    };

    connect();
    return () => {
      alive = false;
      clearTimeout(retry);
      es?.close();
    };
  }, [url]);
}
