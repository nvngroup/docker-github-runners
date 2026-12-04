import { clearGithubCache, type GithubRunner } from "@/lib/github";

/**
 * GitHub falso: intercepta o fetch para `…/actions/runners` (api.github.com e GHES) e responde com `runners`.
 * Nada sai para a rede nos testes. Outras URLs seguem para o fetch real.
 */
type Call = { url: string; auth: string | null };

const realFetch = globalThis.fetch;

export const fakeGithub = {
  runners: [] as GithubRunner[],
  /** status HTTP a devolver (ex.: 401 para simular token sem permissão) */
  status: 200,
  calls: [] as Call[],

  reset() {
    this.runners = [];
    this.status = 200;
    this.calls = [];
    clearGithubCache();
  },

  install() {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (!url.pathname.endsWith("/actions/runners")) return realFetch(input, init);
      const auth = new Headers(init?.headers).get("authorization");
      fakeGithub.calls.push({ url: url.href, auth });
      if (fakeGithub.status !== 200) return Response.json({ message: "fake" }, { status: fakeGithub.status });
      const per = Number(url.searchParams.get("per_page") ?? 30);
      const page = Number(url.searchParams.get("page") ?? 1);
      const slice = fakeGithub.runners.slice((page - 1) * per, page * per);
      return Response.json({ total_count: fakeGithub.runners.length, runners: slice });
    }) as typeof fetch;
  },
};
