import { sha256 } from "./crypto";

/** Como o GitHub vê um runner self-hosted (GET …/actions/runners). */
export type GithubRunner = { name: string; status: "online" | "offline"; busy: boolean };

export type GithubTarget =
  | { scope: "repo"; repoUrl: string }
  | { scope: "org"; orgName: string }
  | { scope: "ent"; enterpriseName: string };

/** Cache curto: o painel consulta a cada poucos segundos e o GitHub limita a 5000 req/h por token. */
const TTL_MS = 10_000;
const MAX_PAGES = 5; // 500 runners por alvo é mais que suficiente
const cache = new Map<string, { at: number; value: Promise<Map<string, GithubRunner>> }>();

/** "https://github.com/o/r" → api.github.com; GHES ("https://ghe.local/o/r") → https://ghe.local/api/v3. */
function apiBase(host: string) {
  return host === "github.com" ? "https://api.github.com" : `https://${host}/api/v3`;
}

function endpointOf(t: GithubTarget): string {
  switch (t.scope) {
    case "repo": {
      const u = new URL(t.repoUrl);
      const [owner, repo] = u.pathname.split("/").filter(Boolean);
      return `${apiBase(u.host)}/repos/${owner}/${repo}/actions/runners`;
    }
    case "org":
      return `https://api.github.com/orgs/${encodeURIComponent(t.orgName)}/actions/runners`;
    case "ent":
      return `https://api.github.com/enterprises/${encodeURIComponent(t.enterpriseName)}/actions/runners`;
  }
}

async function fetchRunners(url: string, token: string): Promise<Map<string, GithubRunner>> {
  const out = new Map<string, GithubRunner>();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await fetch(`${url}?per_page=100&page=${page}`, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new Error(`GitHub respondeu ${res.status} em ${url}`);
    const body = (await res.json()) as { total_count: number; runners: GithubRunner[] };
    for (const r of body.runners) out.set(r.name, { name: r.name, status: r.status, busy: r.busy });
    if (out.size >= body.total_count || body.runners.length < 100) break;
  }
  return out;
}

/**
 * Runners registrados no alvo, por nome. Rejeita se o GitHub falhar (token sem permissão, rede…);
 * a falha também fica no cache pelo TTL, para não martelar a API.
 */
export function listGithubRunners(
  target: GithubTarget,
  token: string,
  fresh = false,
): Promise<Map<string, GithubRunner>> {
  const url = endpointOf(target);
  const key = `${url}#${sha256(token).slice(0, 16)}`;
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = fetchRunners(url, token);
  value.catch(() => {}); // evita "unhandled rejection" enquanto ninguém aguarda
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** Só para os testes. */
export function clearGithubCache() {
  cache.clear();
}
