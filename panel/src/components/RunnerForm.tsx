"use client";

import { useState } from "react";
import { api } from "@/lib/client";
import type { RunnerConfigInput, RunnerView } from "@/lib/schema";
import type { Meta } from "./Dashboard";
import { Field } from "./ui";

type Fields = Record<string, string>;

const DEFAULTS = {
  name: "",
  scope: "repo" as "repo" | "org" | "ent",
  scale: 1,
  repoUrl: "",
  orgName: "",
  enterpriseName: "",
  accessToken: "",
  runnerName: "",
  labels: "docker,linux,x64",
  docker: "dind" as "dind" | "none",
  runnerGroup: "",
  ephemeral: false,
  restartPolicy: "unless-stopped" as "no" | "unless-stopped" | "always" | "on-failure",
  extraEnv: [] as { key: string; value: string }[],
};

export function RunnerForm({
  runner,
  meta,
  onClose,
  onSaved,
}: {
  runner?: RunnerView;
  meta: Meta;
  onClose: () => void;
  onSaved: () => void;
}) {
  const editing = Boolean(runner);
  const [v, setV] = useState({
    ...DEFAULTS,
    ...(runner?.config
      ? {
          name: runner.config.name,
          scope: runner.config.scope,
          scale: runner.config.scale,
          labels: runner.config.labels,
          docker: runner.config.docker,
          ephemeral: runner.config.ephemeral,
          restartPolicy: runner.config.restartPolicy,
          extraEnv: runner.config.extraEnv,
          repoUrl: runner.config.repoUrl ?? "",
          orgName: runner.config.orgName ?? "",
          enterpriseName: runner.config.enterpriseName ?? "",
          runnerName: runner.config.runnerName ?? "",
          runnerGroup: runner.config.runnerGroup ?? "",
        }
      : {}),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState<Fields>({});

  const set = <K extends keyof typeof DEFAULTS>(k: K, val: (typeof DEFAULTS)[K]) => setV((p) => ({ ...p, [k]: val }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setFields({});

    const body: RunnerConfigInput = {
      ...v,
      repoUrl: v.scope === "repo" ? v.repoUrl : undefined,
      orgName: v.scope === "org" ? v.orgName : undefined,
      enterpriseName: v.scope === "ent" ? v.enterpriseName : undefined,
      accessToken: v.accessToken || undefined,
      runnerName: v.runnerName || undefined,
      runnerGroup: v.runnerGroup || undefined,
      extraEnv: v.extraEnv.filter((x) => x.key.trim()),
    };

    const res = await api(
      editing ? "PUT" : "POST",
      editing ? `/api/runners/${encodeURIComponent(runner!.name)}` : "/api/runners",
      body,
    );
    if (res.ok) return onSaved();
    setError(res.error ?? "Falha");
    setFields(res.fields ?? {});
    setBusy(false);
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/70 p-4">
      <form
        onSubmit={submit}
        className="my-8 w-full max-w-2xl space-y-5 rounded-xl border border-zinc-800 bg-zinc-950 p-6"
      >
        <h2 className="text-lg font-semibold">{editing ? `Editar ${runner!.name}` : "Novo runner"}</h2>
        {editing && (
          <p className="rounded-md border border-amber-800 bg-amber-950/40 px-3 py-2 text-xs text-amber-300">
            Alterar qualquer config recria os runners, um de cada vez (e reinicia os que estiverem rodando). Mudar só o
            número de instâncias não mexe nos que já existem.
          </p>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nome" hint="Único neste tenant" error={fields.name}>
            <input
              className="input"
              value={v.name}
              disabled={editing}
              onChange={(e) => set("name", e.target.value)}
              placeholder="meu-repo"
              required
            />
          </Field>
          <Field label="Escopo" error={fields.scope}>
            <select className="input" value={v.scope} onChange={(e) => set("scope", e.target.value as typeof v.scope)}>
              <option value="repo">Repositório</option>
              <option value="org">Organização</option>
              <option value="ent">Enterprise</option>
            </select>
          </Field>
        </div>

        <Field
          label={`Instâncias (scale, 1 a ${meta.maxScale})`}
          hint="Containers idênticos; cada um aparece no GitHub como <nome>, <nome>-2, <nome>-3…"
          error={fields.scale}
        >
          <select className="input" value={v.scale} onChange={(e) => set("scale", Number(e.target.value))}>
            {Array.from({ length: meta.maxScale }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </Field>

        {v.scope === "repo" && (
          <Field label="URL do repositório (REPO_URL)" error={fields.repoUrl}>
            <input
              className="input"
              value={v.repoUrl}
              onChange={(e) => set("repoUrl", e.target.value)}
              placeholder="https://github.com/usuario/repo"
            />
          </Field>
        )}
        {v.scope === "org" && (
          <Field label="Organização (ORG_NAME)" error={fields.orgName}>
            <input className="input" value={v.orgName} onChange={(e) => set("orgName", e.target.value)} />
          </Field>
        )}
        {v.scope === "ent" && (
          <Field label="Enterprise (ENTERPRISE_NAME)" error={fields.enterpriseName}>
            <input className="input" value={v.enterpriseName} onChange={(e) => set("enterpriseName", e.target.value)} />
          </Field>
        )}

        <Field
          label="Personal Access Token (ACCESS_TOKEN)"
          hint={editing ? "Deixe em branco para manter o token atual" : "Escopos: repo, admin:org, workflow"}
          error={fields.accessToken}
        >
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            value={v.accessToken}
            onChange={(e) => set("accessToken", e.target.value)}
            placeholder={editing ? "••••••••  (mantido)" : "ghp_…"}
            required={!editing}
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nome no GitHub (RUNNER_NAME)" hint="Padrão: o nome acima" error={fields.runnerName}>
            <input className="input" value={v.runnerName} onChange={(e) => set("runnerName", e.target.value)} />
          </Field>
          <Field label="Labels (LABELS)" hint="Separadas por vírgula" error={fields.labels}>
            <input className="input" value={v.labels} onChange={(e) => set("labels", e.target.value)} />
          </Field>
          <Field label="Grupo (RUNNER_GROUP)" error={fields.runnerGroup}>
            <input className="input" value={v.runnerGroup} onChange={(e) => set("runnerGroup", e.target.value)} />
          </Field>
          <Field label="Política de restart" error={fields.restartPolicy}>
            <select
              className="input"
              value={v.restartPolicy}
              onChange={(e) => set("restartPolicy", e.target.value as typeof v.restartPolicy)}
            >
              <option value="unless-stopped">unless-stopped</option>
              <option value="always">always</option>
              <option value="on-failure">on-failure</option>
              <option value="no">no</option>
            </select>
          </Field>
        </div>

        <Field
          label="Execução de Docker"
          hint="Use DinD só para jobs confiáveis que precisam de Docker. Sem DinD não há socket ou daemon; ainda não é isolamento para código não confiável."
          error={fields.docker}
        >
          <select
            className="input"
            value={v.docker}
            onChange={(e) => {
              const docker = e.target.value as typeof v.docker;
              setV((p) => ({
                ...p,
                docker,
                labels:
                  docker === "none"
                    ? p.labels
                        .split(",")
                        .filter((label) => label.trim().toLowerCase() !== "docker")
                        .join(",")
                    : p.labels,
              }));
            }}
          >
            <option value="dind">Docker-in-Docker (privilegiado)</option>
            <option value="none">Somente shell (sem daemon Docker)</option>
          </select>
        </Field>
        <div className="flex flex-wrap gap-6 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={v.ephemeral} onChange={(e) => set("ephemeral", e.target.checked)} />
            Efêmero (1 job por registro)
          </label>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm text-zinc-300">Variáveis de ambiente extras</legend>
          {v.extraEnv.map((row, i) => (
            <div key={i} className="flex gap-2">
              <input
                className="input"
                placeholder="CHAVE"
                value={row.key}
                onChange={(e) =>
                  set(
                    "extraEnv",
                    v.extraEnv.map((r, j) => (j === i ? { ...r, key: e.target.value } : r)),
                  )
                }
              />
              <input
                className="input"
                placeholder="valor"
                value={row.value}
                onChange={(e) =>
                  set(
                    "extraEnv",
                    v.extraEnv.map((r, j) => (j === i ? { ...r, value: e.target.value } : r)),
                  )
                }
              />
              <button
                type="button"
                className="btn"
                onClick={() =>
                  set(
                    "extraEnv",
                    v.extraEnv.filter((_, j) => j !== i),
                  )
                }
              >
                ✕
              </button>
            </div>
          ))}
          {Object.entries(fields)
            .filter(([k]) => k.startsWith("extraEnv"))
            .map(([k, m]) => (
              <p key={k} className="text-xs text-red-400">
                {m}
              </p>
            ))}
          <button
            type="button"
            className="btn"
            onClick={() => set("extraEnv", [...v.extraEnv, { key: "", value: "" }])}
          >
            + Adicionar variável
          </button>
        </fieldset>

        {error && (
          <p className="rounded-md border border-red-800 bg-red-950/50 px-3 py-2 text-sm text-red-300">{error}</p>
        )}

        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button className="btn btn-primary" disabled={busy}>
            {busy ? "Aguarde… (pode baixar a imagem)" : editing ? "Salvar" : "Criar e iniciar"}
          </button>
        </div>
      </form>
    </div>
  );
}
