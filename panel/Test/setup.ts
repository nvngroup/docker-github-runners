import { mock } from "bun:test";
import { fakeDocker } from "./support/fake-docker";
import { fakeGithub } from "./support/fake-github";
import { RedirectError } from "./support/redirect";

/**
 * Preload de todos os testes (ver bunfig.toml). Roda antes de qualquer import de `src/`.
 *
 * Segurança: o Bun carrega `panel/.env` sozinho, e ali o DATABASE_URL aponta para o banco real.
 * Os testes de integração APAGAM o banco, então só usam TEST_DATABASE_URL — nunca DATABASE_URL.
 */
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "";
process.env.SECRETS_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.ADMIN_EMAIL = "admin@test.local";
process.env.ADMIN_PASSWORD = "admin-password-123";
process.env.ADMIN_FORCE_PASSWORD = "false";
process.env.DIND_IMAGE = "docker:dind";
process.env.COOKIE_SECURE = "false";
process.env.NEXT_TELEMETRY_DISABLED = "1";

// o cliente Docker lê DOCKER_SOCKET ao ser importado: o servidor falso precisa estar no ar antes
process.env.DOCKER_SOCKET = await fakeDocker.start();

// status dos runners no GitHub (…/actions/runners): nunca sai para a rede
fakeGithub.install();

/* ------------------------------ mocks do Next ------------------------------ */

const g = globalThis as { __testSessionToken?: string };

// Fora de uma requisição do Next, cookies() lança erro; aqui ele lê o token da "sessão atual" do teste.
mock.module("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "panel_session" && g.__testSessionToken ? { name, value: g.__testSessionToken } : undefined,
  }),
}));

// redirect() do Next lança um erro especial; aqui lança um erro inspecionável.
mock.module("next/navigation", () => ({
  redirect: (url: string) => {
    throw new RedirectError(url);
  },
}));
