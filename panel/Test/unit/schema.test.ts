import { describe, expect, test } from "bun:test";
import {
  acceptInviteSchema,
  changePasswordSchema,
  inviteSchema,
  loginSchema,
  MAX_SCALE,
  normalizeRepoUrl,
  runnerConfigSchema,
  tenantCreateSchema,
  tenantPatchSchema,
  userPatchSchema,
} from "@/lib/schema";

const repoRunner = { name: "ci-runner", scope: "repo", repoUrl: "https://github.com/acme/app", accessToken: "ghp_x" };

const issues = (r: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  Object.fromEntries((r.error?.issues ?? []).map((i) => [i.path.join("."), i.message]));

describe("runnerConfigSchema", () => {
  test("aplica os padrões: 1 instância, dind padrão, unless-stopped, sem labels/env", () => {
    const c = runnerConfigSchema.parse(repoRunner);
    expect(c).toMatchObject({
      scale: 1,
      docker: "dind",
      restartPolicy: "unless-stopped",
      ephemeral: false,
      labels: "",
      extraEnv: [],
    });
  });

  test("aceita os três escopos com o campo de destino correspondente", () => {
    expect(runnerConfigSchema.safeParse(repoRunner).success).toBe(true);
    expect(runnerConfigSchema.safeParse({ name: "o", scope: "org", orgName: "acme" }).success).toBe(true);
    expect(runnerConfigSchema.safeParse({ name: "e", scope: "ent", enterpriseName: "big" }).success).toBe(true);
  });

  test("exige o destino de cada escopo", () => {
    expect(issues(runnerConfigSchema.safeParse({ name: "r", scope: "repo" }))).toHaveProperty("repoUrl");
    expect(issues(runnerConfigSchema.safeParse({ name: "o", scope: "org" }))).toHaveProperty("orgName");
    expect(issues(runnerConfigSchema.safeParse({ name: "e", scope: "ent" }))).toHaveProperty("enterpriseName");
  });

  test("valida o formato da URL do repositório", () => {
    for (const repoUrl of [
      "github.com/acme/app",
      "http://github.com/acme/app",
      "https://github.com/acme",
      "https://github.com/a/b/c",
    ])
      expect(issues(runnerConfigSchema.safeParse({ ...repoRunner, repoUrl })).repoUrl).toContain(
        "https://github.com/dono/repo",
      );
  });

  test("normaliza a URL do repositório: tira '/' e '.git' do fim (senão o GitHub responde 404 no registro)", () => {
    for (const repoUrl of [
      "https://github.com/acme/app/",
      "https://github.com/acme/app.git",
      "https://github.com/acme/app.GIT",
      "  https://github.com/acme/app//  ",
    ])
      expect(runnerConfigSchema.parse({ ...repoRunner, repoUrl }).repoUrl).toBe("https://github.com/acme/app");
    expect(normalizeRepoUrl("https://github.com/acme/app.git/")).toBe("https://github.com/acme/app");
    expect(normalizeRepoUrl("https://github.com/acme/app")).toBe("https://github.com/acme/app");
  });

  test("valida o nome do runner", () => {
    for (const name of ["-x", ".x", "com espaço", "a".repeat(64), "", "ação"])
      expect(runnerConfigSchema.safeParse({ ...repoRunner, name }).success).toBe(false);
    for (const name of ["a", "A1", "a.b_c-d", "a".repeat(63)])
      expect(runnerConfigSchema.safeParse({ ...repoRunner, name }).success).toBe(true);
  });

  test(`limita a escala entre 1 e ${MAX_SCALE}`, () => {
    expect(MAX_SCALE).toBe(10);
    expect(runnerConfigSchema.safeParse({ ...repoRunner, scale: 0 }).success).toBe(false);
    expect(runnerConfigSchema.safeParse({ ...repoRunner, scale: 1.5 }).success).toBe(false);
    expect(issues(runnerConfigSchema.safeParse({ ...repoRunner, scale: 11 })).scale).toBe("No máximo 10 instâncias");
    expect(runnerConfigSchema.parse({ ...repoRunner, scale: 10 }).scale).toBe(10);
  });

  test("DinD ou shell sem socket: host rejeitado e shell não anuncia docker", () => {
    expect(runnerConfigSchema.safeParse({ ...repoRunner, docker: "host" }).success).toBe(false);
    expect(runnerConfigSchema.safeParse({ ...repoRunner, docker: "none", labels: "shell,linux,x64" }).success).toBe(
      true,
    );
    expect(runnerConfigSchema.safeParse({ ...repoRunner, docker: "none", labels: "Docker,linux,x64" }).success).toBe(
      false,
    );
  });

  test("rejeita política de reinício desconhecida", () => {
    expect(runnerConfigSchema.safeParse({ ...repoRunner, restartPolicy: "sometimes" }).success).toBe(false);
    for (const restartPolicy of ["no", "always", "on-failure", "unless-stopped"])
      expect(runnerConfigSchema.safeParse({ ...repoRunner, restartPolicy }).success).toBe(true);
  });

  test("variáveis extras: nome válido e nunca uma reservada pelo painel", () => {
    const env = (key: string) => runnerConfigSchema.safeParse({ ...repoRunner, extraEnv: [{ key, value: "v" }] });
    expect(env("MY_VAR").success).toBe(true);
    expect(env("_x1").success).toBe(true);
    expect(issues(env("1BAD"))["extraEnv.0.key"]).toBe("Nome de variável inválido");
    expect(issues(env("WITH-DASH"))["extraEnv.0.key"]).toBe("Nome de variável inválido");
    for (const key of [
      "ACCESS_TOKEN",
      "REPO_URL",
      "RUNNER_NAME",
      "LABELS",
      "EPHEMERAL",
      "RUN_AS_ROOT",
      "DOCKER_HOST",
      "DOCKER_ANYTHING",
    ])
      expect(issues(env(key))["extraEnv.0.key"]).toBe("Variável reservada pelo painel");
  });

  test("variáveis extras: no máximo 30, valor até 4096 caracteres", () => {
    const many = Array.from({ length: 31 }, (_, i) => ({ key: `V${i}`, value: "" }));
    expect(runnerConfigSchema.safeParse({ ...repoRunner, extraEnv: many }).success).toBe(false);
    expect(
      runnerConfigSchema.safeParse({ ...repoRunner, extraEnv: [{ key: "V", value: "x".repeat(4097) }] }).success,
    ).toBe(false);
  });

  test("token é opcional no schema (na edição, em branco mantém o atual)", () => {
    const { accessToken: _t, ...noToken } = repoRunner;
    expect(runnerConfigSchema.safeParse(noToken).success).toBe(true);
  });

  test("apara espaços dos campos de texto", () => {
    const c = runnerConfigSchema.parse({ ...repoRunner, repoUrl: "  https://github.com/acme/app  ", labels: " a,b " });
    expect(c.repoUrl).toBe("https://github.com/acme/app");
    expect(c.labels).toBe("a,b");
  });
});

describe("schemas de conta", () => {
  test("login normaliza o e-mail e exige senha", () => {
    expect(loginSchema.parse({ email: "  USER@Example.COM ", password: "x" }).email).toBe("user@example.com");
    expect(loginSchema.safeParse({ email: "nao-e-email", password: "x" }).success).toBe(false);
    expect(loginSchema.safeParse({ email: "a@b.co", password: "" }).success).toBe(false);
  });

  test("senha nova: mínimo de 10 caracteres", () => {
    expect(issues(changePasswordSchema.safeParse({ currentPassword: "a", newPassword: "curta" })).newPassword).toBe(
      "A senha precisa ter ao menos 10 caracteres",
    );
    expect(changePasswordSchema.safeParse({ currentPassword: "a", newPassword: "x".repeat(10) }).success).toBe(true);
    expect(changePasswordSchema.safeParse({ currentPassword: "a", newPassword: "x".repeat(201) }).success).toBe(false);
  });

  test("aceite de convite: nome opcional (reset), mas com pelo menos 2 letras se vier", () => {
    expect(acceptInviteSchema.safeParse({ password: "x".repeat(10) }).success).toBe(true);
    expect(acceptInviteSchema.safeParse({ name: "A", password: "x".repeat(10) }).success).toBe(false);
  });

  test("convite: só papéis de tenant (nunca platform_admin)", () => {
    expect(inviteSchema.safeParse({ email: "a@b.co", role: "operator" }).success).toBe(true);
    expect(inviteSchema.safeParse({ email: "a@b.co", role: "platform_admin" }).success).toBe(false);
  });

  test("patch de usuário não pode ser vazio", () => {
    expect(userPatchSchema.safeParse({}).success).toBe(false);
    expect(userPatchSchema.safeParse({ disabled: true }).success).toBe(true);
    expect(userPatchSchema.safeParse({ role: "viewer" }).success).toBe(true);
  });
});

describe("schemas de tenant", () => {
  test("criação: slug normalizado e quotas padrão", () => {
    const t = tenantCreateSchema.parse({ name: "Acme", slug: "ACME-01" });
    expect(t).toEqual({
      name: "Acme",
      slug: "acme-01",
      maxRunners: 3,
      maxInstances: 5,
      instanceCpus: 2,
      instanceMemoryMb: 4096,
    });
  });

  test("slug: 2 a 31 caracteres, sem começar com '-'", () => {
    for (const slug of ["a", "-acme", "acme_1", "a".repeat(32)])
      expect(tenantCreateSchema.safeParse({ name: "Acme", slug }).success).toBe(false);
  });

  test("limites das quotas", () => {
    const base = { name: "Acme", slug: "acme" };
    expect(tenantCreateSchema.safeParse({ ...base, maxRunners: 101 }).success).toBe(false);
    expect(tenantCreateSchema.safeParse({ ...base, instanceCpus: 0.25 }).success).toBe(false);
    expect(tenantCreateSchema.safeParse({ ...base, instanceMemoryMb: 128 }).success).toBe(false);
    expect(tenantCreateSchema.safeParse({ ...base, maxRunners: 0, maxInstances: 0 }).success).toBe(true);
  });

  test("patch não pode ser vazio", () => {
    expect(tenantPatchSchema.safeParse({}).success).toBe(false);
    expect(tenantPatchSchema.safeParse({ disabled: true }).success).toBe(true);
  });
});
