import http from "node:http";
import { StringDecoder } from "node:string_decoder";
import { HttpError } from "./errors";

/**
 * Cliente mínimo da Docker Engine API sobre o socket Unix / named pipe.
 * Usa apenas node:http (funciona em Node e Bun) e não precisa de dependências.
 */

const SOCKET =
  process.env.DOCKER_SOCKET ??
  (process.platform === "win32" ? "//./pipe/dockerDesktopLinuxEngine" : "/var/run/docker.sock");

export class DockerError extends HttpError {}

type Res = { status: number; body: Buffer };

function request(method: string, path: string, body?: unknown, timeoutMs = 60_000): Promise<Res> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = http.request(
      {
        socketPath: SOCKET,
        method,
        path,
        headers: payload ? { "Content-Type": "application/json", "Content-Length": payload.length } : undefined,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error("Timeout falando com o Docker")));
    req.on("error", (err) =>
      reject(new DockerError(502, `Não foi possível conectar ao Docker (${SOCKET}): ${(err as Error).message}`)),
    );
    if (payload) req.write(payload);
    req.end();
  });
}

async function json<T>(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T> {
  const res = await request(method, path, body, timeoutMs);
  if (res.status >= 400) throw toError(res);
  return (res.body.length ? JSON.parse(res.body.toString("utf8")) : undefined) as T;
}

async function ok(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<void> {
  const res = await request(method, path, body, timeoutMs);
  // 304 = já estava no estado desejado (start/stop)
  if (res.status >= 400 && res.status !== 304) throw toError(res);
}

function toError(res: Res): DockerError {
  let message = res.body.toString("utf8");
  try {
    message = JSON.parse(message).message ?? message;
  } catch {
    /* corpo não era JSON */
  }
  return new DockerError(res.status, message || `Docker respondeu ${res.status}`);
}

/* ------------------------------ tipos ------------------------------ */

export type ContainerSummary = {
  Id: string;
  Names: string[];
  Image: string;
  State: string;
  Status: string;
  Created: number;
  Labels: Record<string, string>;
};

export type ContainerInspect = {
  Id: string;
  Name: string;
  Created: string;
  Config: {
    Image: string;
    Env: string[] | null;
    Labels: Record<string, string>;
    Tty: boolean;
  };
  HostConfig: Record<string, unknown>;
  State: {
    Status: string;
    Running: boolean;
    Paused: boolean;
    Restarting: boolean;
    StartedAt: string;
    FinishedAt: string;
    ExitCode: number;
    OOMKilled: boolean;
    Error: string;
  };
};

export type CreateContainerBody = {
  Image: string;
  Cmd?: string[];
  Env: string[];
  Labels: Record<string, string>;
  HostConfig: {
    Binds?: string[];
    Privileged?: boolean;
    NetworkMode?: string;
    /** bytes */
    Memory?: number;
    MemorySwap?: number;
    PidsLimit?: number;
    Init?: boolean;
    LogConfig?: { Type: string; Config: Record<string, string> };
    /** 1e9 = 1 CPU */
    NanoCpus?: number;
    RestartPolicy: { Name: string; MaximumRetryCount?: number };
  };
  NetworkingConfig?: { EndpointsConfig: Record<string, { Aliases?: string[] }> };
};

/* ------------------------------ operações ------------------------------ */

const enc = encodeURIComponent;

export const docker = {
  info: () => json<{ NCPU: number; MemTotal: number }>("GET", "/info"),

  ping: () => request("GET", "/_ping").then((r) => r.status === 200),

  /** Containers que têm TODOS os labels ("chave" ou "chave=valor"). */
  listByLabel: (...labels: string[]) =>
    json<ContainerSummary[]>("GET", `/containers/json?all=true&filters=${enc(JSON.stringify({ label: labels }))}`),

  /** Cria a rede (bridge) se ainda não existir. */
  async ensureNetwork(name: string, labels: Record<string, string>): Promise<void> {
    const res = await request("GET", `/networks/${enc(name)}`);
    if (res.status === 200) return;
    if (res.status !== 404) throw toError(res);
    await json("POST", "/networks/create", { Name: name, Driver: "bridge", Labels: labels });
  },
  async removeNetwork(name: string): Promise<void> {
    const res = await request("DELETE", `/networks/${enc(name)}`);
    if (res.status >= 400 && res.status !== 404) throw toError(res);
  },

  /** Idempotente: se o volume já existe, o Docker devolve o existente. */
  ensureVolume: (name: string, labels: Record<string, string>) =>
    json("POST", "/volumes/create", { Name: name, Labels: labels }),
  async removeVolume(name: string): Promise<void> {
    const res = await request("DELETE", `/volumes/${enc(name)}?force=true`);
    if (res.status >= 400 && res.status !== 404) throw toError(res);
  },

  inspect: (id: string) => json<ContainerInspect>("GET", `/containers/${enc(id)}/json`),

  create: (name: string, body: CreateContainerBody) =>
    json<{ Id: string }>("POST", `/containers/create?name=${enc(name)}`, body),

  start: (id: string) => ok("POST", `/containers/${enc(id)}/start`),
  // t = segundos até SIGKILL; o runner usa o SIGTERM para se desregistrar do GitHub.
  stop: (id: string, t = 30) => ok("POST", `/containers/${enc(id)}/stop?t=${t}`, undefined, (t + 30) * 1000),
  restart: (id: string, t = 30) => ok("POST", `/containers/${enc(id)}/restart?t=${t}`, undefined, (t + 30) * 1000),
  rename: (id: string, name: string) => ok("POST", `/containers/${enc(id)}/rename?name=${enc(name)}`),
  pause: (id: string) => ok("POST", `/containers/${enc(id)}/pause`),
  unpause: (id: string) => ok("POST", `/containers/${enc(id)}/unpause`),
  remove: (id: string) => ok("DELETE", `/containers/${enc(id)}?force=true&v=true`, undefined, 90_000),

  async imageExists(image: string): Promise<boolean> {
    const res = await request("GET", `/images/${image}/json`);
    return res.status === 200;
  },

  async pull(image: string): Promise<void> {
    const { name, tag } = splitImage(image);
    const res = await request("POST", `/images/create?fromImage=${enc(name)}&tag=${enc(tag)}`, undefined, 15 * 60_000);
    if (res.status >= 400) throw toError(res);
    // O pull responde 200 mesmo quando falha; o erro vem num evento do stream.
    for (const line of res.body.toString("utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const evt = JSON.parse(line);
        if (evt.error) throw new DockerError(502, `Falha ao baixar a imagem: ${evt.error}`);
      } catch (e) {
        if (e instanceof DockerError) throw e;
      }
    }
  },

  async logs(id: string, tail = 300): Promise<string> {
    const info = await docker.inspect(id);
    const res = await request(
      "GET",
      `/containers/${enc(id)}/logs?stdout=true&stderr=true&timestamps=true&tail=${tail}`,
    );
    if (res.status >= 400) throw toError(res);
    return info.Config.Tty ? res.body.toString("utf8") : demux(res.body);
  },

  /**
   * Acompanha os logs (follow=true): chama `onText` a cada trecho novo, já sem o cabeçalho multiplexado.
   * Resolve quando o Docker encerra o stream (container parou/foi removido) ou quando `signal` aborta.
   */
  async followLogs(id: string, tail: number, signal: AbortSignal, onText: (text: string) => void): Promise<void> {
    const info = await docker.inspect(id);
    const decode = info.Config.Tty ? rawDecoder(onText) : demuxDecoder(onText);
    await new Promise<void>((resolve, reject) => {
      if (signal.aborted) return resolve();
      const req = http.request(
        {
          socketPath: SOCKET,
          method: "GET",
          path: `/containers/${enc(id)}/logs?follow=true&stdout=true&stderr=true&timestamps=true&tail=${tail}`,
        },
        (res) => {
          if ((res.statusCode ?? 0) >= 400) {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () => reject(toError({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) })));
            return;
          }
          res.on("data", (c: Buffer) => decode(c));
          res.on("end", resolve);
          res.on("close", resolve);
          res.on("error", () => resolve()); // abortado pelo cliente
        },
      );
      const abort = () => {
        req.destroy();
        resolve();
      };
      signal.addEventListener("abort", abort, { once: true });
      req.on("close", () => signal.removeEventListener("abort", abort));
      req.on("error", (err) => {
        if (signal.aborted) return resolve();
        reject(new DockerError(502, `Não foi possível conectar ao Docker (${SOCKET}): ${err.message}`));
      });
      req.end();
    });
  },
};

/** TTY: texto cru; o StringDecoder segura bytes UTF-8 partidos entre chunks. */
function rawDecoder(onText: (text: string) => void) {
  const dec = new StringDecoder("utf8");
  return (chunk: Buffer) => {
    const s = dec.write(chunk);
    if (s) onText(s);
  };
}

/** Stream multiplexado em pedaços: os frames ([stream,0,0,0,size BE] + payload) podem chegar partidos. */
export function demuxDecoder(onText: (text: string) => void) {
  let buf: Buffer = Buffer.alloc(0);
  const decs = new Map<number, StringDecoder>(); // um por stream (stdout/stderr)
  return (chunk: Buffer) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    let out = "";
    let i = 0;
    while (i + 8 <= buf.length) {
      const size = buf.readUInt32BE(i + 4);
      if (i + 8 + size > buf.length) break; // frame incompleto: espera o resto
      const stream = buf.readUInt8(i);
      let dec = decs.get(stream);
      if (!dec) {
        dec = new StringDecoder("utf8");
        decs.set(stream, dec);
      }
      out += dec.write(buf.subarray(i + 8, i + 8 + size));
      i += 8 + size;
    }
    buf = buf.subarray(i);
    if (out) onText(out);
  };
}

/** "repo/img:tag" → {name, tag}; respeita registries com porta ("host:5000/img"). */
function splitImage(image: string): { name: string; tag: string } {
  const at = image.indexOf("@");
  if (at !== -1) return { name: image.slice(0, at), tag: image.slice(at + 1) };
  const colon = image.lastIndexOf(":");
  if (colon > image.lastIndexOf("/")) return { name: image.slice(0, colon), tag: image.slice(colon + 1) };
  return { name: image, tag: "latest" };
}

/** Remove o cabeçalho de 8 bytes do stream multiplexado (stdout/stderr). */
function demux(buf: Buffer): string {
  const out: string[] = [];
  let i = 0;
  while (i + 8 <= buf.length) {
    const size = buf.readUInt32BE(i + 4);
    out.push(buf.subarray(i + 8, i + 8 + size).toString("utf8"));
    i += 8 + size;
  }
  return out.join("");
}
