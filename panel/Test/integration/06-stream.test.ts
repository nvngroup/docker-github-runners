import { beforeAll, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import * as adminStreamRoute from "@/app/api/admin/stream/route";
import * as logoutRoute from "@/app/api/auth/logout/route";
import * as runnersRoute from "@/app/api/runners/route";
import * as streamRoute from "@/app/api/stream/route";
import { SESSION_COOKIE } from "@/lib/constants";
import { fakeDocker } from "../support/fake-docker";
import { fakeGithub } from "../support/fake-github";
import { call, createTenantWithOwner, hasDb, loginAdmin, resetEnvironment, type TenantFixture } from "../support/http";

const g = globalThis as { __testSessionToken?: string };

type Evt = { event: string; data: unknown };

/** Abre o stream como o navegador (EventSource) e devolve um leitor de eventos nomeados. */
async function openStream(token?: string, handler: (req: NextRequest) => Promise<Response> = streamRoute.GET) {
  const ac = new AbortController();
  const headers = new Headers(token ? { cookie: `${SESSION_COOKIE}=${token}` } : {});
  g.__testSessionToken = token; // lido pelo mock de next/headers
  let res: Response;
  try {
    res = await handler(new NextRequest("http://panel.test/stream", { headers, signal: ac.signal }));
  } finally {
    g.__testSessionToken = undefined;
  }
  // só lê como stream se o servidor abriu um (401/403 voltam em JSON)
  const isStream = res.headers.get("content-type")?.startsWith("text/event-stream");
  const reader = isStream ? res.body?.pipeThrough(new TextDecoderStream()).getReader() : undefined;
  let buf = "";
  /** Próximo evento nomeado (pula retry/ping); null quando o servidor encerra. */
  const next = async (): Promise<Evt | null> => {
    for (;;) {
      const i = buf.indexOf("\n\n");
      if (i !== -1) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const event = block.match(/^event: (.+)$/m)?.[1];
        if (event) return { event, data: JSON.parse(block.match(/^data: (.+)$/m)?.[1] ?? "null") };
        continue;
      }
      if (!reader) return null;
      const { value, done } = await reader.read();
      if (done) return null;
      buf += value;
    }
  };
  const close = () => {
    ac.abort();
    reader?.cancel().catch(() => {});
  };
  return { res, next, close };
}

describe.skipIf(!hasDb)("dashboard em tempo real (SSE /api/stream)", () => {
  let admin: string;
  let acme: TenantFixture;

  beforeAll(async () => {
    await resetEnvironment();
    fakeGithub.reset();
    admin = await loginAdmin();
    acme = await createTenantWithOwner(admin, "acme");
  });

  test("sem sessão: 401 em JSON (não abre stream)", async () => {
    const { res } = await openStream();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Não autenticado" });
  });

  test("admin da plataforma (sem tenant): 403", async () => {
    const { res } = await openStream(admin);
    expect(res.status).toBe(403);
  });

  test("primeiro evento traz runners + meta, iguais às rotas JSON", async () => {
    await call(runnersRoute.POST, {
      method: "POST",
      token: acme.ownerToken,
      body: { name: "ci", scope: "org", orgName: "acme", accessToken: "ghp_x", scale: 1 },
    });
    fakeGithub.reset(); // o POST já consultou o GitHub (e guardou no cache) antes deste cenário
    fakeGithub.runners = [{ name: "ci", status: "online", busy: true }];

    const s = await openStream(acme.ownerToken);
    expect(s.res.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    const first = await s.next();
    s.close();

    const list = await call(runnersRoute.GET, { token: acme.ownerToken });
    expect(first?.event).toBe("snapshot");
    const snap = first?.data as { runners: unknown[]; meta: { quota: { usage: unknown }; maxScale: number } };
    expect(snap.runners).toEqual(list.body);
    expect((snap.runners[0] as { instances: { activity: string }[] }).instances[0].activity).toBe("busy");
    expect(snap.meta.quota.usage).toEqual({ runners: 1, instances: 1 });
    expect(snap.meta.maxScale).toBe(10);
  });

  test("logout no meio do stream: event: unauthorized e o servidor encerra", async () => {
    const s = await openStream(acme.ownerToken);
    expect((await s.next())?.event).toBe("snapshot");
    await call(logoutRoute.POST, { method: "POST", token: acme.ownerToken });
    expect((await s.next())?.event).toBe("unauthorized"); // no próximo ciclo (~3s)
    expect(await s.next()).toBeNull();
  }, 10_000);
});

describe.skipIf(!hasDb)("painel da plataforma em tempo real (SSE /api/admin/stream)", () => {
  let admin: string;
  let owner: string;

  beforeAll(async () => {
    await resetEnvironment();
    fakeGithub.reset();
    admin = await loginAdmin();
    owner = (await createTenantWithOwner(admin, "globex")).ownerToken;
    await call(runnersRoute.POST, {
      method: "POST",
      token: owner,
      body: { name: "build", scope: "org", orgName: "globex", accessToken: "ghp_y", scale: 1 },
    });
  });

  test("usuário de tenant: 403 (só o admin da plataforma)", async () => {
    const { res } = await openStream(owner, adminStreamRoute.GET);
    expect(res.status).toBe(403);
  });

  test("snapshot traz tenants, runners de todos os tenants e legados", async () => {
    const s = await openStream(admin, adminStreamRoute.GET);
    const first = await s.next();
    s.close();
    expect(first?.event).toBe("snapshot");
    const d = first?.data as { tenants: { slug: string }[]; runners: { name: string; tenantName: string }[] };
    expect(d).toMatchObject({ legacy: [], runnersError: null });
    expect(d.tenants.map((t) => t.slug)).toEqual(["globex"]);
    expect(d.runners.map((r) => [r.name, r.tenantName])).toEqual([["build", "Tenant globex"]]);
  });

  test("Docker fora do ar: tenants continuam vindo e o erro vai em runnersError", async () => {
    fakeDocker.failNext("GET", /^\/containers\/json$/, 500, "daemon fora");
    const s = await openStream(admin, adminStreamRoute.GET);
    const first = await s.next();
    s.close();
    expect(first?.event).toBe("snapshot");
    const d = first?.data as { tenants: unknown[]; runners: unknown[]; runnersError: string };
    expect(d.tenants).toHaveLength(1);
    expect(d.runners).toEqual([]);
    expect(d.runnersError).toBe("daemon fora");
  });
});
