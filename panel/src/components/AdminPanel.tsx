"use client";

import { useCallback, useState } from "react";
import { api, inviteLink } from "@/lib/client";
import { useEventStream } from "@/lib/useEventStream";
import type { AdminRunnerView, LegacyView } from "@/lib/runners";
import type { RunnerAction, TenantView } from "@/lib/schema";
import { runnerStyle } from "./Dashboard";
import { TeamManager } from "./TeamManager";
import { ErrorBox, Field, LinkModal, Modal } from "./ui";

type Tab = "tenants" | "runners" | "legacy";

type AdminSnapshot = {
  tenants: TenantView[];
  runners: AdminRunnerView[];
  legacy: LegacyView[];
  runnersError: string | null;
};

export function AdminPanel({ meId }: { meId: string }) {
  const [tab, setTab] = useState<Tab>("tenants");
  const [tenants, setTenants] = useState<TenantView[] | null>(null);
  const [runners, setRunners] = useState<AdminRunnerView[]>([]);
  const [legacy, setLegacy] = useState<LegacyView[]>([]);
  const [error, setError] = useState("");
  const [tenantForm, setTenantForm] = useState<TenantView | "new" | null>(null);
  const [team, setTeam] = useState<TenantView | null>(null);
  const [link, setLink] = useState<{ title: string; url: string } | null>(null);
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    const [t, r, l] = await Promise.all([
      api<TenantView[]>("GET", "/api/admin/tenants"),
      api<AdminRunnerView[]>("GET", "/api/admin/runners"),
      api<LegacyView[]>("GET", "/api/admin/legacy"),
    ]);
    if (t.ok) setTenants(t.data);
    else setError(t.error ?? "Falha ao carregar tenants");
    // Docker fora do ar não deve esconder a gestão de tenants
    if (r.ok) setRunners(r.data);
    else if (t.ok) setError(r.error ?? "Falha ao ler runners");
    if (l.ok) setLegacy(l.data);
  }, []);

  // Tempo real via SSE (/api/admin/stream). Erros do stream ficam à parte para não apagar o erro de uma ação.
  const [streamError, setStreamError] = useState("");
  useEventStream<AdminSnapshot>("/api/admin/stream", {
    onSnapshot: (d) => {
      setTenants(d.tenants);
      // Docker fora do ar: mantém a última lista de runners e mostra o erro; tenants seguem atualizando
      if (d.runnersError === null) {
        setRunners(d.runners);
        setLegacy(d.legacy);
      }
      setStreamError(d.runnersError ?? "");
    },
    onError: setStreamError,
  });

  async function run(key: string, fn: () => Promise<{ ok: boolean; error?: string }>) {
    setBusy(key);
    setError("");
    const res = await fn();
    if (!res.ok) setError(res.error ?? "Falha");
    await load();
    setBusy("");
  }

  const tabs: { id: Tab; label: string }[] = [
    { id: "tenants", label: `Tenants${tenants ? ` (${tenants.length})` : ""}` },
    { id: "runners", label: `Runners (${runners.length})` },
    ...(legacy.length ? [{ id: "legacy" as Tab, label: `Legados (${legacy.length})` }] : []),
  ];

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Plataforma</h1>
        {tab === "tenants" && (
          <button className="btn btn-primary" onClick={() => setTenantForm("new")}>
            + Novo tenant
          </button>
        )}
      </div>

      <div className="mb-4 flex gap-1 border-b border-zinc-800">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${
              tab === t.id ? "border-emerald-500 text-white" : "border-transparent text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {(error || streamError) && (
        <div className="mb-4">
          <ErrorBox>{error || streamError}</ErrorBox>
        </div>
      )}

      {tab === "tenants" &&
        (tenants === null ? (
          <p className="text-sm text-zinc-400">Carregando…</p>
        ) : tenants.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-700 p-10 text-center text-sm text-zinc-400">
            Nenhum tenant. Crie o primeiro e convide o owner pelo e-mail.
          </div>
        ) : (
          <ul className="space-y-3">
            {tenants.map((t) => (
              <li key={t.id} className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="flex items-center gap-2 font-medium">
                      <span className={`h-2.5 w-2.5 rounded-full ${t.disabled ? "bg-zinc-500" : "bg-emerald-500"}`} />
                      {t.name}
                      <span className="text-xs font-normal text-zinc-500">{t.slug}</span>
                      {t.disabled && (
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-xs text-zinc-400">desativado</span>
                      )}
                    </h2>
                    <p className="mt-1 text-sm text-zinc-400">
                      {t.userCount} usuário(s) · runners {t.runnerCount}/{t.maxRunners} · instâncias {t.instanceCount}/
                      {t.maxInstances}
                    </p>
                    <p className="mt-0.5 text-xs text-zinc-500">
                      por instância: {t.instanceCpus} CPU · {t.instanceMemoryMb} MB
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button className="btn" onClick={() => setTeam(t)}>
                      Equipe
                    </button>
                    <button className="btn" onClick={() => setTenantForm(t)}>
                      Editar
                    </button>
                    <button
                      className="btn"
                      disabled={busy === t.id}
                      onClick={() => {
                        if (
                          !t.disabled &&
                          !confirm(`Desativar "${t.name}"? Os usuários perdem o acesso e os runners são parados.`)
                        )
                          return;
                        run(t.id, () => api("PATCH", `/api/admin/tenants/${t.id}`, { disabled: !t.disabled }));
                      }}
                    >
                      {t.disabled ? "Ativar" : "Desativar"}
                    </button>
                    <button
                      className="btn btn-danger"
                      disabled={busy === t.id}
                      onClick={() => {
                        const typed = prompt(
                          `Excluir "${t.name}" apaga usuários, runners e containers. Digite o identificador (${t.slug}) para confirmar:`,
                        );
                        if (typed === t.slug) run(t.id, () => api("DELETE", `/api/admin/tenants/${t.id}`));
                      }}
                    >
                      Excluir
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ))}

      {tab === "runners" &&
        (runners.length === 0 ? (
          <p className="text-sm text-zinc-400">Nenhum runner em nenhum tenant.</p>
        ) : (
          <ul className="space-y-3">
            {runners.map((r) => {
              const key = `${r.tenantId}/${r.name}`;
              const s = runnerStyle(r);
              const base = `/api/admin/runners/${r.tenantId}/${encodeURIComponent(r.name)}`;
              const act = (a: RunnerAction) => run(key, () => api("POST", `${base}/${a}`));
              return (
                <li
                  key={key}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4"
                >
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 text-sm font-medium">
                      <span className={`h-2.5 w-2.5 rounded-full ${s.dot}`} />
                      {r.name} <span className="text-xs font-normal text-zinc-500">· {r.tenantName}</span>
                    </p>
                    <p className="mt-0.5 text-xs text-zinc-500">
                      {s.label} · ×{r.instances.length} · {r.config.image}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button className="btn" disabled={busy === key} onClick={() => act("stop")}>
                      Parar
                    </button>
                    <button className="btn" disabled={busy === key} onClick={() => act("start")}>
                      Iniciar
                    </button>
                    <button
                      className="btn btn-danger"
                      disabled={busy === key}
                      onClick={() =>
                        confirm(`Excluir o runner "${r.name}" de ${r.tenantName}?`) &&
                        run(key, () => api("DELETE", base))
                      }
                    >
                      Excluir
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        ))}

      {tab === "legacy" && (
        <div className="space-y-3">
          <p className="text-sm text-zinc-400">
            Runners criados antes do multi-tenant (sem dono). Importar move o runner para um tenant: a config e o token
            são lidos dos containers, e ele é recriado no novo modelo (com Docker isolado). Ele fica offline por alguns
            segundos.
          </p>
          {legacy.map((l) => (
            <LegacyRow
              key={l.name}
              item={l}
              tenants={(tenants ?? []).filter((t) => !t.disabled)}
              busy={busy === `legacy:${l.name}`}
              onAdopt={(tenantId) =>
                run(`legacy:${l.name}`, () =>
                  api("POST", `/api/admin/legacy/${encodeURIComponent(l.name)}/adopt`, { tenantId }),
                )
              }
            />
          ))}
        </div>
      )}

      {tenantForm && (
        <TenantForm
          tenant={tenantForm === "new" ? null : tenantForm}
          onClose={() => setTenantForm(null)}
          onSaved={(token, email) => {
            setTenantForm(null);
            load();
            if (token) setLink({ title: `Convite do owner (${email})`, url: inviteLink(token) });
          }}
        />
      )}

      {team && (
        <Modal
          title={`Equipe · ${team.name}`}
          wide
          onClose={() => {
            setTeam(null);
            load();
          }}
        >
          <TeamManager
            meId={meId}
            endpoints={{
              load: `/api/admin/tenants/${team.id}/team`,
              invite: `/api/admin/tenants/${team.id}/invites`,
              revokeInvite: (id) => `/api/admin/tenants/${team.id}/invites/${id}`,
              userBase: "/api/admin/users",
            }}
          />
        </Modal>
      )}

      {link && <LinkModal title={link.title} link={link.url} onClose={() => setLink(null)} />}
    </div>
  );
}

function LegacyRow({
  item,
  tenants,
  busy,
  onAdopt,
}: {
  item: LegacyView;
  tenants: TenantView[];
  busy: boolean;
  onAdopt: (tenantId: string) => void;
}) {
  const [tenantId, setTenantId] = useState("");
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
      <div className="min-w-0">
        <p className="text-sm font-medium">{item.name}</p>
        <p className="text-xs text-zinc-500">
          {item.scope} · {item.target} · {item.instances} container(s) · {item.image}
        </p>
      </div>
      <div className="flex gap-2">
        <select className="input w-auto!" value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
          <option value="">Escolha o tenant…</option>
          {tenants.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <button
          className="btn btn-primary"
          disabled={!tenantId || busy}
          onClick={() =>
            confirm(`Importar "${item.name}"? O runner será recriado e ficará offline por alguns segundos.`) &&
            onAdopt(tenantId)
          }
        >
          {busy ? "Importando…" : "Importar"}
        </button>
      </div>
    </div>
  );
}

function TenantForm({
  tenant,
  onClose,
  onSaved,
}: {
  tenant: TenantView | null;
  onClose: () => void;
  onSaved: (inviteToken?: string, ownerEmail?: string) => void;
}) {
  const [v, setV] = useState({
    name: tenant?.name ?? "",
    slug: tenant?.slug ?? "",
    ownerEmail: "",
    maxRunners: tenant?.maxRunners ?? 3,
    maxInstances: tenant?.maxInstances ?? 5,
    instanceCpus: tenant?.instanceCpus ?? 2,
    instanceMemoryMb: tenant?.instanceMemoryMb ?? 4096,
  });
  const [error, setError] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [slugTouched, setSlugTouched] = useState(false);
  const set = <K extends keyof typeof v>(k: K, val: (typeof v)[K]) => setV((p) => ({ ...p, [k]: val }));

  const slugify = (s: string) =>
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 31);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setFields({});
    const quotas = {
      maxRunners: v.maxRunners,
      maxInstances: v.maxInstances,
      instanceCpus: v.instanceCpus,
      instanceMemoryMb: v.instanceMemoryMb,
    };
    const res = tenant
      ? await api("PATCH", `/api/admin/tenants/${tenant.id}`, { name: v.name, ...quotas })
      : await api<{ inviteToken?: string }>("POST", "/api/admin/tenants", {
          name: v.name,
          slug: v.slug,
          ownerEmail: v.ownerEmail || undefined,
          ...quotas,
        });
    if (res.ok) return onSaved((res.data as { inviteToken?: string } | undefined)?.inviteToken, v.ownerEmail);
    setError(res.error ?? "Falha");
    setFields(res.fields ?? {});
    setBusy(false);
  }

  const num = (k: "maxRunners" | "maxInstances" | "instanceCpus" | "instanceMemoryMb", step = 1) => (
    <input
      className="input"
      type="number"
      min={0}
      step={step}
      value={v[k]}
      onChange={(e) => set(k, Number(e.target.value))}
    />
  );

  return (
    <Modal title={tenant ? `Editar ${tenant.name}` : "Novo tenant"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Nome" error={fields.name}>
          <input
            className="input"
            value={v.name}
            autoFocus
            onChange={(e) => {
              set("name", e.target.value);
              if (!tenant && !slugTouched) set("slug", slugify(e.target.value));
            }}
          />
        </Field>
        {!tenant && (
          <>
            <Field label="Identificador" hint="Único; não pode ser alterado depois" error={fields.slug}>
              <input
                className="input"
                value={v.slug}
                onChange={(e) => {
                  setSlugTouched(true);
                  set("slug", e.target.value);
                }}
              />
            </Field>
            <Field
              label="E-mail do owner (opcional)"
              hint="Gera um link de convite para a primeira pessoa do tenant"
              error={fields.ownerEmail}
            >
              <input
                className="input"
                type="email"
                value={v.ownerEmail}
                onChange={(e) => set("ownerEmail", e.target.value)}
              />
            </Field>
          </>
        )}
        <fieldset className="grid grid-cols-2 gap-4">
          <legend className="mb-2 text-sm text-zinc-300">Limites do plano</legend>
          <Field label="Máx. de runners" error={fields.maxRunners}>
            {num("maxRunners")}
          </Field>
          <Field label="Máx. de instâncias (total)" error={fields.maxInstances}>
            {num("maxInstances")}
          </Field>
          <Field label="CPUs por instância" error={fields.instanceCpus}>
            {num("instanceCpus", 0.5)}
          </Field>
          <Field label="Memória por instância (MB)" error={fields.instanceMemoryMb}>
            {num("instanceMemoryMb", 256)}
          </Field>
        </fieldset>
        <p className="text-xs text-zinc-500">
          CPU e memória limitam o Docker de cada instância (onde os jobs rodam). Mudanças valem para instâncias novas ou
          recriadas (ao iniciar ou editar o runner).
        </p>
        {error && !Object.keys(fields).length && <ErrorBox>{error}</ErrorBox>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button className="btn btn-primary" disabled={busy || !v.name || (!tenant && !v.slug)}>
            {tenant ? "Salvar" : "Criar tenant"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
