import { rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Docker Engine API falsa, em memória, servida num socket Unix (o painel recebe o caminho em
 * DOCKER_SOCKET, como faria com /var/run/docker.sock). Implementa só os endpoints que
 * `src/lib/docker.ts` chama, o suficiente para exercitar o ciclo de vida completo dos runners.
 */

export type FakeContainer = {
  Id: string;
  Name: string;
  Image: string;
  State: "created" | "running" | "paused" | "exited" | "restarting";
  Env: string[];
  Labels: Record<string, string>;
  HostConfig: Record<string, unknown>;
  NetworkingConfig?: unknown;
  Tty: boolean;
  logs: string[];
};

type Failure = { method: string; path: RegExp; status: number; message: string };

type Send = (status: number, payload?: unknown, raw?: Buffer | string) => void;

export class FakeDocker {
  containers = new Map<string, FakeContainer>();
  networks = new Map<string, Record<string, string>>();
  volumes = new Map<string, Record<string, string>>();
  images = new Set<string>();
  /** Imagens cujo pull "falha" (o Docker responde 200 e manda o erro no stream). */
  brokenImages = new Set<string>();
  /** Requisições recebidas, em ordem ("METHOD /path"). */
  calls: string[] = [];
  private failures: Failure[] = [];
  private seq = 0;
  private server?: http.Server;
  socket = "";
  /** Capacidade sintética, não representa o host dos testes. */
  info = { NCPU: 64, MemTotal: 256 * 1024 ** 3 };

  reset() {
    this.containers.clear();
    this.networks.clear();
    this.volumes.clear();
    this.images.clear();
    this.brokenImages.clear();
    this.calls = [];
    this.info = { NCPU: 64, MemTotal: 256 * 1024 ** 3 };
    this.failures = [];
    for (const f of this.followers) f.res.end();
    this.followers.clear();
  }

  /** Conexões de `logs?follow=true` abertas. */
  private followers = new Set<{ id: string; res: http.ServerResponse }>();

  /** Nova linha de log no container: entra no histórico e vai para quem está em follow. */
  emitLog(id: string, line: string) {
    const c = this.containers.get(id);
    if (!c) throw new Error(`container ${id} não existe`);
    c.logs.push(line);
    for (const f of this.followers) if (f.id === id) f.res.write(encodeLog(c, line));
  }

  /** Encerra o follow do container (como o Docker faz quando ele para, reinicia ou é removido). */
  endFollowers(id: string) {
    for (const f of this.followers) {
      if (f.id !== id) continue;
      this.followers.delete(f);
      f.res.end();
    }
  }

  /** Faz a próxima requisição que casar responder com erro. */
  failNext(method: string, path: RegExp, status = 500, message = "falha simulada") {
    this.failures.push({ method, path, status, message });
  }

  /** Containers com todos os labels dados. */
  byLabel(labels: Record<string, string>) {
    return [...this.containers.values()].filter((c) => Object.entries(labels).every(([k, v]) => c.Labels[k] === v));
  }

  find(idOrName: string) {
    const name = idOrName.replace(/^\//, "");
    return this.containers.get(idOrName) ?? [...this.containers.values()].find((c) => c.Name === name);
  }

  /** Semeia um container criado "por fora" do painel (ex.: runner legado). */
  seed(c: Partial<FakeContainer> & { Name: string; Image: string }): FakeContainer {
    const full: FakeContainer = {
      Id: this.newId(),
      State: "running",
      Env: [],
      Labels: {},
      HostConfig: {},
      Tty: false,
      logs: [],
      ...c,
    };
    this.containers.set(full.Id, full);
    return full;
  }

  private newId() {
    return (++this.seq).toString(16).padStart(12, "0") + "f".repeat(52);
  }

  async start(): Promise<string> {
    // socket Unix também funciona no Windows 10+ (o Bun não escuta HTTP em named pipe)
    this.socket = join(tmpdir(), `panel-fake-docker-${process.pid}-${Date.now()}.sock`);
    rmSync(this.socket, { force: true });
    this.server = http.createServer((req, res) => this.handle(req, res));
    await new Promise<void>((resolve) => this.server!.listen(this.socket, resolve));
    this.server.unref();
    return this.socket;
  }

  /* ------------------------------ roteamento ------------------------------ */

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const url = new URL(req.url ?? "/", "http://docker");
      const method = req.method ?? "GET";
      this.calls.push(`${method} ${url.pathname}`);

      const send: Send = (status, payload, raw) => {
        if (raw !== undefined) {
          res.writeHead(status);
          res.end(raw);
          return;
        }
        res.writeHead(status, payload === undefined ? {} : { "Content-Type": "application/json" });
        res.end(payload === undefined ? undefined : JSON.stringify(payload));
      };

      const failure = this.failures.find((f) => f.method === method && f.path.test(url.pathname));
      if (failure) {
        this.failures.splice(this.failures.indexOf(failure), 1);
        return send(failure.status, { message: failure.message });
      }

      try {
        this.route(method, url, text ? JSON.parse(text) : undefined, send, res);
      } catch (err) {
        send(500, { message: (err as Error).message });
      }
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private route(method: string, url: URL, body: any, send: Send, res: http.ServerResponse) {
    const p = url.pathname;
    const q = url.searchParams;
    let m: RegExpMatchArray | null;

    if (method === "GET" && p === "/_ping") return send(200, undefined, "OK");
    if (method === "GET" && p === "/info") return send(200, this.info);

    /* ---- containers ---- */
    if (method === "GET" && p === "/containers/json") {
      const labels: string[] = JSON.parse(q.get("filters") ?? "{}").label ?? [];
      const list = [...this.containers.values()].filter((c) =>
        labels.every((l) => {
          const [k, ...rest] = l.split("=");
          return rest.length ? c.Labels[k] === rest.join("=") : k in c.Labels;
        }),
      );
      return send(
        200,
        list.map((c) => ({
          Id: c.Id,
          Names: [`/${c.Name}`],
          Image: c.Image,
          State: c.State,
          Status: c.State === "running" ? "Up 1 minute" : c.State,
          Created: 0,
          Labels: c.Labels,
        })),
      );
    }

    if (method === "POST" && p === "/containers/create") {
      const name = q.get("name")!;
      if (this.find(name)) return send(409, { message: `Conflict. The container name "/${name}" is already in use` });
      if (!this.images.has(body.Image)) return send(404, { message: `No such image: ${body.Image}` });
      const c: FakeContainer = {
        Id: this.newId(),
        Name: name,
        Image: body.Image,
        State: "created",
        Env: body.Env ?? [],
        Labels: body.Labels ?? {},
        HostConfig: body.HostConfig ?? {},
        NetworkingConfig: body.NetworkingConfig,
        Tty: false,
        logs: [`runner ${name} configurado`, "Listening for Jobs"],
      };
      this.containers.set(c.Id, c);
      return send(201, { Id: c.Id, Warnings: [] });
    }

    if ((m = p.match(/^\/containers\/([^/]+)\/json$/)) && method === "GET") {
      const c = this.find(decodeURIComponent(m[1]));
      if (!c) return send(404, { message: "No such container" });
      return send(200, {
        Id: c.Id,
        Name: `/${c.Name}`,
        Created: new Date().toISOString(),
        Config: { Image: c.Image, Env: c.Env, Labels: c.Labels, Tty: c.Tty },
        HostConfig: c.HostConfig,
        State: {
          Status: c.State,
          Running: c.State === "running",
          Paused: c.State === "paused",
          Restarting: false,
          StartedAt: "",
          FinishedAt: "",
          ExitCode: 0,
          OOMKilled: false,
          Error: "",
        },
      });
    }

    if ((m = p.match(/^\/containers\/([^/]+)\/logs$/)) && method === "GET") {
      const c = this.find(decodeURIComponent(m[1]));
      if (!c) return send(404, { message: "No such container" });
      const tail = Number(q.get("tail")) || c.logs.length;
      const body = Buffer.concat(c.logs.slice(-tail).map((l) => encodeLog(c, l)));
      // follow num container rodando: a conexão fica aberta (emitLog escreve; parar/remover encerra)
      if (q.get("follow") === "true" && c.State === "running") {
        res.writeHead(200);
        res.write(body);
        const f = { id: c.Id, res };
        this.followers.add(f);
        res.on("close", () => this.followers.delete(f));
        return;
      }
      return send(200, undefined, body);
    }

    if ((m = p.match(/^\/containers\/([^/]+)\/(start|stop|restart|pause|unpause|rename)$/)) && method === "POST") {
      const c = this.find(decodeURIComponent(m[1]));
      if (!c) return send(404, { message: "No such container" });
      switch (m[2]) {
        case "start":
          if (c.State === "running") return send(304);
          if (c.State === "paused") return send(409, { message: "cannot start a paused container" });
          c.State = "running";
          break;
        case "stop":
          if (c.State === "exited" || c.State === "created") return send(304);
          if (c.State === "paused") return send(409, { message: "cannot stop a paused container" });
          c.State = "exited";
          this.endFollowers(c.Id);
          break;
        case "restart":
          c.State = "running";
          this.endFollowers(c.Id);
          break;
        case "pause":
          if (c.State !== "running") return send(409, { message: "container is not running" });
          c.State = "paused";
          break;
        case "unpause":
          if (c.State !== "paused") return send(409, { message: "container is not paused" });
          c.State = "running";
          break;
        case "rename": {
          const name = q.get("name")!;
          if (this.find(name)) return send(409, { message: "name already in use" });
          c.Name = name;
          break;
        }
      }
      return send(204);
    }

    if ((m = p.match(/^\/containers\/([^/]+)$/)) && method === "DELETE") {
      const c = this.find(decodeURIComponent(m[1]));
      if (!c) return send(404, { message: "No such container" });
      this.containers.delete(c.Id);
      this.endFollowers(c.Id);
      return send(204);
    }

    /* ---- redes ---- */
    if ((m = p.match(/^\/networks\/([^/]+)$/))) {
      const name = decodeURIComponent(m[1]);
      if (method === "GET")
        return this.networks.has(name) ? send(200, { Name: name }) : send(404, { message: "network not found" });
      if (method === "DELETE") {
        if (!this.networks.has(name)) return send(404, { message: "network not found" });
        this.networks.delete(name);
        return send(204);
      }
    }
    if (method === "POST" && p === "/networks/create") {
      this.networks.set(body.Name, body.Labels ?? {});
      return send(201, { Id: body.Name });
    }

    /* ---- volumes ---- */
    if (method === "POST" && p === "/volumes/create") {
      if (!this.volumes.has(body.Name)) this.volumes.set(body.Name, body.Labels ?? {});
      return send(201, { Name: body.Name });
    }
    if ((m = p.match(/^\/volumes\/([^/]+)$/)) && method === "DELETE") {
      const name = decodeURIComponent(m[1]);
      if (!this.volumes.has(name)) return send(404, { message: "no such volume" });
      this.volumes.delete(name);
      return send(204);
    }

    /* ---- imagens (o nome vem sem encode: "/images/repo/img:tag/json") ---- */
    if ((m = p.match(/^\/images\/(.+)\/json$/)) && method === "GET")
      return this.images.has(m[1]) ? send(200, { Id: m[1] }) : send(404, { message: "No such image" });
    if (method === "POST" && p === "/images/create") {
      const ref = `${q.get("fromImage")}:${q.get("tag")}`;
      if (this.brokenImages.has(ref))
        return send(200, undefined, `{"status":"Pulling"}\n{"error":"manifest for ${ref} not found"}\n`);
      this.images.add(ref);
      return send(200, undefined, `{"status":"Pulling from ${ref}"}\n{"status":"Downloaded"}\n`);
    }

    send(404, { message: `fake-docker: rota não implementada ${method} ${p}` });
  }
}

export const fakeDocker = new FakeDocker();

/** Linha como o Docker manda em `logs?timestamps=true`: crua (TTY) ou num frame multiplexado. */
function encodeLog(c: FakeContainer, line: string): Buffer {
  const payload = Buffer.from(`2026-01-01T00:00:00Z ${line}\n`, "utf8");
  if (c.Tty) return payload;
  // stream multiplexado: [stream, 0, 0, 0, tamanho (uint32 BE)] + payload
  const head = Buffer.alloc(8);
  head.writeUInt8(1, 0);
  head.writeUInt32BE(payload.length, 4);
  return Buffer.concat([head, payload]);
}
