import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { api, inviteLink } from "@/lib/client";

/** Cliente do navegador (src/lib/client.ts): fetch + window simulados. */

type Recorded = { url: string; init: RequestInit };
let calls: Recorded[] = [];
let next: Response;
const realFetch = globalThis.fetch;
const w = globalThis as unknown as { window?: { location: { href: string; origin: string } } };

beforeEach(() => {
  calls = [];
  w.window = { location: { href: "http://panel.test/", origin: "http://panel.test" } };
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return next;
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete w.window;
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("api()", () => {
  test("GET sem corpo: sem Content-Type e sem cache", async () => {
    next = json(200, [{ name: "r1" }]);
    const r = await api("GET", "/api/runners");
    expect(r).toEqual({ ok: true, status: 200, data: [{ name: "r1" }], error: undefined, fields: undefined });
    expect(calls[0].init).toMatchObject({ method: "GET", cache: "no-store" });
    expect(calls[0].init.headers).toBeUndefined();
    expect(calls[0].init.body).toBeUndefined();
  });

  test("POST envia JSON", async () => {
    next = json(201, { name: "r1" });
    await api("POST", "/api/runners", { name: "r1" });
    expect(calls[0].init.headers).toEqual({ "Content-Type": "application/json" });
    expect(calls[0].init.body).toBe('{"name":"r1"}');
  });

  test("204 vira data undefined", async () => {
    next = new Response(null, { status: 204 });
    const r = await api("DELETE", "/api/runners/r1");
    expect(r.ok).toBe(true);
    expect(r.data).toBeUndefined();
  });

  test("erro expõe mensagem e erros por campo", async () => {
    next = json(422, { error: "Dados inválidos", fields: { name: "Nome já usado" } });
    const r = await api("POST", "/api/runners", {});
    expect(r).toMatchObject({ ok: false, status: 422, error: "Dados inválidos", fields: { name: "Nome já usado" } });
  });

  test("erro sem JSON usa mensagem genérica", async () => {
    next = new Response("<html>", { status: 502 });
    const r = await api("GET", "/api/runners");
    expect(r.error).toBe("Erro 502");
  });

  test("401 manda para o login", async () => {
    next = json(401, { error: "Não autenticado" });
    await api("GET", "/api/runners");
    expect(w.window!.location.href).toBe("/login");
  });

  test("401 no login e no convite NÃO redireciona (mostra o erro no formulário)", async () => {
    for (const url of ["/api/auth/login", "/api/invites/abc"]) {
      w.window!.location.href = "http://panel.test/login";
      next = json(401, { error: "E-mail ou senha incorretos" });
      const r = await api("POST", url, {});
      expect(r.error).toBe("E-mail ou senha incorretos");
      expect(w.window!.location.href).toBe("http://panel.test/login");
    }
  });
});

test("inviteLink usa a origem atual", () => {
  expect(inviteLink("tok123")).toBe("http://panel.test/invite/tok123");
});
