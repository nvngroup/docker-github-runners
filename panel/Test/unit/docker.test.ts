import { beforeEach, describe, expect, test } from "bun:test";
import { DockerError, demuxDecoder, docker } from "@/lib/docker";
import { fakeDocker } from "../support/fake-docker";

/** Cliente da Docker Engine API (src/lib/docker.ts) falando com o Docker falso pelo socket. */

beforeEach(() => fakeDocker.reset());

describe("cliente Docker", () => {
  test("ping e capacidade do host", async () => {
    expect(await docker.ping()).toBe(true);
    expect(await docker.info()).toEqual(fakeDocker.info);
  });

  test("pull separa nome e tag (inclusive registry com porta)", async () => {
    await docker.pull("registry.local:5000/team/img:1.2");
    await docker.pull("library/redis");
    expect(fakeDocker.images.has("registry.local:5000/team/img:1.2")).toBe(true);
    expect(fakeDocker.images.has("library/redis:latest")).toBe(true);
    expect(await docker.imageExists("library/redis:latest")).toBe(true);
    expect(await docker.imageExists("nao/existe:1")).toBe(false);
  });

  test("pull com erro no stream (HTTP 200) vira DockerError 502", async () => {
    fakeDocker.brokenImages.add("acme/quebrada:1");
    const err = await docker.pull("acme/quebrada:1").catch((e) => e);
    expect(err).toBeInstanceOf(DockerError);
    expect(err.status).toBe(502);
    expect(err.message).toContain("Falha ao baixar a imagem");
  });

  test("ciclo de vida de um container e erros HTTP mapeados", async () => {
    fakeDocker.images.add("alpine:3");
    const { Id } = await docker.create("c1", {
      Image: "alpine:3",
      Env: ["A=1"],
      Labels: { x: "1" },
      HostConfig: { RestartPolicy: { Name: "" } },
    });
    expect((await docker.inspect(Id)).Config.Env).toEqual(["A=1"]);

    await docker.start(Id);
    await docker.start(Id); // 304: já estava rodando, não é erro
    await docker.pause(Id);
    await docker.unpause(Id);
    await docker.restart(Id);
    await docker.stop(Id, 1);
    await docker.rename(Id, "c1-novo");
    expect(fakeDocker.find("c1-novo")?.State).toBe("exited");

    const conflict = await docker
      .create("c1-novo", { Image: "alpine:3", Env: [], Labels: {}, HostConfig: { RestartPolicy: { Name: "" } } })
      .catch((e) => e);
    expect(conflict).toBeInstanceOf(DockerError);
    expect(conflict.status).toBe(409);

    await docker.remove(Id);
    const missing = await docker.inspect(Id).catch((e) => e);
    expect(missing.status).toBe(404);
    expect(missing.message).toBe("No such container");
  });

  test("listByLabel filtra por chave e por chave=valor", async () => {
    fakeDocker.seed({ Name: "a", Image: "x", Labels: { team: "red", app: "1" } });
    fakeDocker.seed({ Name: "b", Image: "x", Labels: { team: "blue" } });
    expect((await docker.listByLabel("team")).map((c) => c.Names[0]).sort()).toEqual(["/a", "/b"]);
    expect((await docker.listByLabel("team=red")).map((c) => c.Names[0])).toEqual(["/a"]);
    expect(await docker.listByLabel("team=red", "app=2")).toEqual([]);
  });

  test("redes e volumes: criação idempotente e remoção tolerante a 404", async () => {
    await docker.ensureNetwork("n1", { a: "1" });
    await docker.ensureNetwork("n1", { a: "1" });
    expect(fakeDocker.calls.filter((c) => c === "POST /networks/create")).toHaveLength(1);
    await docker.removeNetwork("n1");
    await docker.removeNetwork("n1");
    expect(fakeDocker.networks.size).toBe(0);

    await docker.ensureVolume("v1", {});
    await docker.ensureVolume("v1", {});
    await docker.removeVolume("v1");
    await docker.removeVolume("v1");
    expect(fakeDocker.volumes.size).toBe(0);
  });

  test("logs: remove o cabeçalho do stream multiplexado; TTY vem cru", async () => {
    const plain = fakeDocker.seed({ Name: "p", Image: "x", logs: ["linha 1", "linha 2", "linha 3"] });
    expect(await docker.logs(plain.Id, 2)).toBe("2026-01-01T00:00:00Z linha 2\n2026-01-01T00:00:00Z linha 3\n");

    const tty = fakeDocker.seed({ Name: "t", Image: "x", Tty: true, logs: ["oi"] });
    expect(await docker.logs(tty.Id)).toBe("2026-01-01T00:00:00Z oi\n");
  });

  test("erro com corpo JSON usa a mensagem do Docker", async () => {
    fakeDocker.failNext("POST", /\/start$/, 500, "daemon explodiu");
    fakeDocker.seed({ Name: "s", Image: "x", State: "exited" });
    const err = await docker.start("s").catch((e) => e);
    expect(err).toBeInstanceOf(DockerError);
    expect(err).toMatchObject({ status: 500, message: "daemon explodiu" });
  });
});

describe("logs em follow", () => {
  const frame = (stream: number, text: string) => {
    const payload = Buffer.from(text, "utf8");
    const head = Buffer.alloc(8);
    head.writeUInt8(stream, 0);
    head.writeUInt32BE(payload.length, 4);
    return Buffer.concat([head, payload]);
  };

  test("demux junta frames que chegam partidos (cabeçalho, payload e UTF-8 no meio)", () => {
    const out: string[] = [];
    const decode = demuxDecoder((t) => out.push(t));
    const all = Buffer.concat([frame(1, "olá "), frame(2, "erro\n"), frame(1, "ação ✓\n")]);
    // corta em pedaços de 3 bytes: parte cabeçalhos e caracteres multibyte
    for (let i = 0; i < all.length; i += 3) decode(all.subarray(i, i + 3));
    expect(out.join("")).toBe("olá erro\nação ✓\n");
  });

  test("entrega o tail e depois as linhas novas; termina quando o container para", async () => {
    const c = fakeDocker.seed({ Name: "f", Image: "x", State: "running", logs: ["a", "b", "c"] });
    const got: string[] = [];
    const done = docker.followLogs(c.Id, 2, new AbortController().signal, (t) => got.push(t));

    await waitFor(() => got.join("").includes("c\n"));
    fakeDocker.emitLog(c.Id, "nova linha");
    await waitFor(() => got.join("").includes("nova linha"));
    await docker.stop(c.Id);
    await done; // resolve sozinho: o Docker fechou o stream

    expect(got.join("")).toBe("2026-01-01T00:00:00Z b\n2026-01-01T00:00:00Z c\n2026-01-01T00:00:00Z nova linha\n");
  });

  test("abortar encerra o follow sem erro", async () => {
    const c = fakeDocker.seed({ Name: "g", Image: "x", State: "running", logs: ["a"] });
    const ac = new AbortController();
    const got: string[] = [];
    const done = docker.followLogs(c.Id, 10, ac.signal, (t) => got.push(t));
    await waitFor(() => got.length > 0);
    ac.abort();
    await done;
    expect(got.join("")).toBe("2026-01-01T00:00:00Z a\n");
  });

  test("container inexistente: DockerError 404", async () => {
    const err = await docker.followLogs("nao-existe", 10, new AbortController().signal, () => {}).catch((e) => e);
    expect(err).toBeInstanceOf(DockerError);
    expect(err.status).toBe(404);
  });
});

async function waitFor(cond: () => boolean, timeoutMs = 2000) {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error("condição não atendida a tempo");
    await Bun.sleep(5);
  }
}
