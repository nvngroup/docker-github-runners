"use client";

export type ApiResult<T> = {
  ok: boolean;
  status: number;
  data: T;
  error?: string;
  fields?: Record<string, string>;
};

/** fetch JSON com tratamento padrão: 401 manda para o login; erros viram {error, fields}. */
export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<ApiResult<T>> {
  const res = await fetch(url, {
    method,
    cache: "no-store",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401 && !url.startsWith("/api/auth/login") && !url.startsWith("/api/invites")) {
    window.location.href = "/login";
  }
  const data = (res.status === 204 ? undefined : await res.json().catch(() => ({}))) as T & {
    error?: string;
    fields?: Record<string, string>;
  };
  return {
    ok: res.ok,
    status: res.status,
    data,
    error: res.ok ? undefined : ((data as { error?: string })?.error ?? `Erro ${res.status}`),
    fields: res.ok ? undefined : (data as { fields?: Record<string, string> })?.fields,
  };
}

export const inviteLink = (token: string) => `${window.location.origin}/invite/${token}`;
