import { z } from "zod";

const envKey = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Máximo de instâncias (containers) por runner. */
export const MAX_SCALE = 10;

/** Variáveis que o painel define; o tenant não pode sobrescrevê-las. */
const RESERVED_ENV = new Set([
  "ACCESS_TOKEN",
  "REPO_URL",
  "RUNNER_SCOPE",
  "ORG_NAME",
  "ENTERPRISE_NAME",
  "RUNNER_NAME",
  "RUNNER_NAME_PREFIX",
  "RUNNER_WORKDIR",
  "RUNNER_GROUP",
  "LABELS",
  "EPHEMERAL",
  "RUN_AS_ROOT",
]);

/* ------------------------------ runners ------------------------------ */

/**
 * A imagem do runner monta a chamada da API a partir de REPO_URL; um ".git" ou "/" no fim
 * vira 404 ao pedir o token de registro ("Invalid configuration provided for token").
 */
export const normalizeRepoUrl = (url: string) =>
  url
    .trim()
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");

export const runnerConfigSchema = z
  .object({
    /** Nome no painel (único por tenant). */
    name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/, "Use letras, números, '.', '_' ou '-' (máx. 63)"),
    scope: z.enum(["repo", "org", "ent"]),
    /** Quantidade de instâncias idênticas (1 a MAX_SCALE). */
    scale: z.number().int().min(1).max(MAX_SCALE, `No máximo ${MAX_SCALE} instâncias`).default(1),
    repoUrl: z.string().transform(normalizeRepoUrl).optional(),
    orgName: z.string().trim().optional(),
    enterpriseName: z.string().trim().optional(),
    /** Em branco na edição = mantém o token atual. */
    accessToken: z.string().trim().optional(),
    runnerName: z.string().trim().max(64).optional(),
    labels: z.string().trim().default(""),
    runnerGroup: z.string().trim().optional(),
    ephemeral: z.boolean().default(false),
    /** DinD para jobs Docker confiáveis; none não fornece daemon nem socket do host. */
    docker: z.enum(["dind", "none"]).default("dind"),
    restartPolicy: z.enum(["no", "unless-stopped", "always", "on-failure"]).default("unless-stopped"),
    extraEnv: z
      .array(
        z.object({
          key: z
            .string()
            .trim()
            .regex(envKey, "Nome de variável inválido")
            .refine((k) => !RESERVED_ENV.has(k) && !k.startsWith("DOCKER_"), "Variável reservada pelo painel"),
          value: z.string().max(4096),
        }),
      )
      .max(30)
      .default([]),
  })
  .superRefine((c, ctx) => {
    const need = (field: "repoUrl" | "orgName" | "enterpriseName", msg: string) => {
      if (!c[field]) ctx.addIssue({ code: "custom", path: [field], message: msg });
    };
    if (c.docker === "none" && c.labels.split(",").some((label) => label.trim().toLowerCase() === "docker"))
      ctx.addIssue({
        code: "custom",
        path: ["labels"],
        message: "Um runner sem Docker não pode anunciar o label docker",
      });
    if (c.scope === "repo") {
      need("repoUrl", "Informe a URL do repositório");
      if (c.repoUrl && !/^https:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+$/.test(c.repoUrl))
        ctx.addIssue({
          code: "custom",
          path: ["repoUrl"],
          message: "Use o formato https://github.com/dono/repo",
        });
    }
    if (c.scope === "org") need("orgName", "Informe o nome da organização");
    if (c.scope === "ent") need("enterpriseName", "Informe o nome da enterprise");
  });

export type RunnerConfig = z.infer<typeof runnerConfigSchema>;
export type RunnerConfigInput = z.input<typeof runnerConfigSchema>;

/** O que o painel devolve ao navegador: nunca contém o token. */
export type PublicRunnerConfig = Omit<RunnerConfig, "accessToken" | "docker"> & {
  docker: "dind" | "none";
  image: string;
};

export type ContainerState =
  | "running"
  | "paused"
  | "stopped"
  | "restarting"
  | "created"
  | "removing"
  | "dead"
  /** a instância existe no banco mas o container não (ex.: removido por fora) */
  | "missing";

/** Estado do grupo: "partial" quando as instâncias não estão todas iguais. */
export type RunnerState = ContainerState | "partial";

/**
 * O que o runner está fazendo, lido dos processos do container (só quando state = "running"):
 * - starting: o container subiu, mas o Runner.Listener ainda não (configurando/registrando no GitHub)
 * - idle: Runner.Listener conectado, aguardando job
 * - busy: há um Runner.Worker, ou seja, um job em execução
 */
export type RunnerActivity = "starting" | "idle" | "busy";

export type InstanceView = {
  /** 1..scale */
  index: number;
  containerName: string;
  state: ContainerState;
  status: string;
  /** null quando o container não está rodando ou os processos não puderam ser lidos */
  activity: RunnerActivity | null;
};

/** Um runner = grupo de 1..MAX_SCALE instâncias com a mesma configuração. */
export type RunnerView = {
  name: string;
  state: RunnerState;
  instances: InstanceView[];
  /** config.scale é o desejado (banco). */
  config: PublicRunnerConfig;
};

export const RUNNER_ACTIONS = ["start", "stop", "restart", "pause", "unpause"] as const;
export type RunnerAction = (typeof RUNNER_ACTIONS)[number];

/* ------------------------------ contas ------------------------------ */

export const TENANT_ROLES = ["owner", "operator", "viewer"] as const;
export type TenantRole = (typeof TENANT_ROLES)[number];
export type Role = TenantRole | "platform_admin";

export const ROLE_LABEL: Record<Role, string> = {
  platform_admin: "Admin da plataforma",
  owner: "Owner",
  operator: "Operador",
  viewer: "Leitor",
};

const email = z.string().trim().toLowerCase().email("E-mail inválido").max(200);

export const passwordSchema = z
  .string()
  .min(10, "A senha precisa ter ao menos 10 caracteres")
  .max(200, "Senha longa demais");

export const loginSchema = z.object({ email, password: z.string().min(1).max(200) });

export const acceptInviteSchema = z.object({
  /** Obrigatório para convites; ignorado na redefinição de senha. */
  name: z.string().trim().min(2, "Informe seu nome").max(100).optional(),
  password: passwordSchema,
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: passwordSchema,
});

export const inviteSchema = z.object({ email, role: z.enum(TENANT_ROLES) });

export const userPatchSchema = z
  .object({ role: z.enum(TENANT_ROLES), disabled: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nada para alterar");

const quota = {
  maxRunners: z.number().int().min(0).max(100),
  maxInstances: z.number().int().min(0).max(500),
  instanceCpus: z.number().min(0.5).max(64),
  instanceMemoryMb: z.number().int().min(256).max(262144),
};

export const tenantCreateSchema = z.object({
  name: z.string().trim().min(2, "Informe o nome").max(100),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,30}$/, "2 a 31 caracteres: letras minúsculas, números e '-'"),
  ownerEmail: email.optional(),
  maxRunners: quota.maxRunners.default(3),
  maxInstances: quota.maxInstances.default(5),
  instanceCpus: quota.instanceCpus.default(2),
  instanceMemoryMb: quota.instanceMemoryMb.default(4096),
});

export const tenantPatchSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    ...quota,
    disabled: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nada para alterar");

/* ------------------------------ views ------------------------------ */

export type TenantView = {
  id: string;
  name: string;
  slug: string;
  maxRunners: number;
  maxInstances: number;
  instanceCpus: number;
  instanceMemoryMb: number;
  disabled: boolean;
  createdAt: string;
  runnerCount: number;
  instanceCount: number;
  userCount: number;
};

export type UserView = {
  id: string;
  email: string;
  name: string;
  role: Role;
  tenantId: string | null;
  disabled: boolean;
  createdAt: string;
};

export type InviteView = {
  id: string;
  kind: "invite" | "reset";
  email: string;
  role: TenantRole | null;
  expiresAt: string;
};
