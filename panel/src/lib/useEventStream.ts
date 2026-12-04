"use client";

import { useEffect, useRef } from "react";
import { api } from "./client";

export type EventStreamHandlers<T> = {
  /** estado completo, enviado sempre que algo muda no servidor (streams de snapshot) */
  onSnapshot?: (data: T) => void;
  /** outros eventos nomeados do stream (ex.: logs: reset, append, state), já com o JSON interpretado */
  events?: Record<string, (data: unknown) => void>;
  /** falha no servidor (ex.: Docker fora) ou sem conexão; o stream segue tentando */
  onError: (message: string) => void;
};

/**
 * Assina um stream SSE do painel (ver lib/sse.ts). Queda de rede: o EventSource reconecta sozinho.
 * Recusa do servidor (401, 503…): 401 leva ao login; o resto tenta de novo a cada 5s.
 * `event: unauthorized` (sessão encerrada no meio do stream) também leva ao login.
 * Trocar `url` fecha a conexão e abre outra; `null` não conecta.
 */
export function useEventStream<T>(url: string | null, handlers: EventStreamHandlers<T>) {
  // handlers mais recentes sem reabrir a conexão a cada render
  const ref = useRef(handlers);
  ref.current = handlers;
  // os nomes dos eventos são fixos por componente; só entram na assinatura na conexão
  const eventNames = Object.keys(handlers.events ?? {}).join(",");

  useEffect(() => {
    if (!url) return;
    let alive = true;
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const parse = (e: Event) => JSON.parse((e as MessageEvent<string>).data);

    const connect = () => {
      es = new EventSource(url);
      es.addEventListener("snapshot", (e) => ref.current.onSnapshot?.(parse(e)));
      for (const name of eventNames ? eventNames.split(",") : []) {
        es.addEventListener(name, (e) => ref.current.events?.[name]?.(parse(e)));
      }
      es.addEventListener("fail", (e) => ref.current.onError((parse(e) as { error: string }).error));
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
  }, [url, eventNames]);
}
