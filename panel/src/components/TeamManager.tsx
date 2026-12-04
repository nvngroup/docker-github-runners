"use client";

import { useCallback, useEffect, useState } from "react";
import { api, inviteLink } from "@/lib/client";
import { type InviteView, ROLE_LABEL, TENANT_ROLES, type TenantRole, type UserView } from "@/lib/schema";
import { ErrorBox, Field, LinkModal } from "./ui";

export type TeamEndpoints = {
  load: string;
  invite: string;
  revokeInvite: (id: string) => string;
  /** PATCH/DELETE em `${userBase}/${id}` e POST em `${userBase}/${id}/reset` */
  userBase: string;
};

type AuditRow = { at: string; user: string | null; action: string; target: string | null };
type Loaded = { users: UserView[]; invites: InviteView[]; audit?: AuditRow[] };

export function TeamManager({ endpoints, meId }: { endpoints: TeamEndpoints; meId: string }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState("");
  const [link, setLink] = useState<{ title: string; url: string } | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<TenantRole>("operator");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await api<Loaded>("GET", endpoints.load);
    if (res.ok) setData(res.data);
    else setError(res.error ?? "Falha ao carregar");
  }, [endpoints.load]);

  useEffect(() => {
    load();
  }, [load]);

  async function act(fn: () => Promise<{ ok: boolean; error?: string }>) {
    setError("");
    const res = await fn();
    if (!res.ok) setError(res.error ?? "Falha");
    await load();
  }

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setFields({});
    const res = await api<{ token: string }>("POST", endpoints.invite, { email, role });
    if (res.ok) {
      setLink({ title: `Convite para ${email}`, url: inviteLink(res.data.token) });
      setEmail("");
      await load();
    } else {
      setError(res.error ?? "Falha");
      setFields(res.fields ?? {});
    }
    setBusy(false);
  }

  async function reset(u: UserView) {
    const res = await api<{ token: string }>("POST", `${endpoints.userBase}/${u.id}/reset`);
    if (res.ok) setLink({ title: `Redefinir senha de ${u.name}`, url: inviteLink(res.data.token) });
    else setError(res.error ?? "Falha");
  }

  if (!data) return <p className="text-sm text-zinc-400">{error || "Carregando…"}</p>;

  return (
    <div className="space-y-8">
      {error && <ErrorBox>{error}</ErrorBox>}

      <section>
        <h2 className="mb-3 font-medium">Usuários</h2>
        <ul className="divide-y divide-zinc-800 rounded-xl border border-zinc-800 bg-zinc-900/60">
          {data.users.map((u) => {
            const me = u.id === meId;
            return (
              <li key={u.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm">
                    {u.name} {me && <span className="text-xs text-zinc-500">(você)</span>}
                    {u.disabled && (
                      <span className="ml-2 rounded bg-zinc-800 px-1.5 py-0.5 text-xs text-zinc-400">desativado</span>
                    )}
                  </p>
                  <p className="truncate text-xs text-zinc-500">{u.email}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    className="input w-auto!"
                    value={u.role}
                    disabled={me}
                    onChange={(e) => act(() => api("PATCH", `${endpoints.userBase}/${u.id}`, { role: e.target.value }))}
                  >
                    {TENANT_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {ROLE_LABEL[r]}
                      </option>
                    ))}
                  </select>
                  <button className="btn" disabled={me} onClick={() => reset(u)}>
                    Link de senha
                  </button>
                  <button
                    className="btn"
                    disabled={me}
                    onClick={() => act(() => api("PATCH", `${endpoints.userBase}/${u.id}`, { disabled: !u.disabled }))}
                  >
                    {u.disabled ? "Ativar" : "Desativar"}
                  </button>
                  <button
                    className="btn btn-danger"
                    disabled={me}
                    onClick={() =>
                      confirm(`Remover ${u.email}?`) && act(() => api("DELETE", `${endpoints.userBase}/${u.id}`))
                    }
                  >
                    Remover
                  </button>
                </div>
              </li>
            );
          })}
          {data.users.length === 0 && <li className="px-4 py-3 text-sm text-zinc-400">Nenhum usuário ainda.</li>}
        </ul>
      </section>

      <section>
        <h2 className="mb-3 font-medium">Convidar</h2>
        <form
          onSubmit={invite}
          className="grid gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 sm:grid-cols-[1fr_auto_auto] sm:items-end"
        >
          <Field label="E-mail" error={fields.email}>
            <input
              className="input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="pessoa@empresa.com"
            />
          </Field>
          <Field label="Papel" error={fields.role}>
            <select className="input" value={role} onChange={(e) => setRole(e.target.value as TenantRole)}>
              {TENANT_ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABEL[r]}
                </option>
              ))}
            </select>
          </Field>
          <button className="btn btn-primary" disabled={busy || !email}>
            Gerar link de convite
          </button>
        </form>
        <p className="mt-2 text-xs text-zinc-500">
          Owner gerencia equipe e runners · Operador gerencia runners · Leitor só visualiza. O painel não envia e-mail:
          você copia o link e envia à pessoa.
        </p>

        {data.invites.length > 0 && (
          <ul className="mt-4 divide-y divide-zinc-800 rounded-xl border border-zinc-800">
            {data.invites.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
                <span className="truncate">
                  {i.email}{" "}
                  <span className="text-xs text-zinc-500">
                    {i.kind === "reset" ? "redefinição de senha" : i.role ? ROLE_LABEL[i.role] : ""} · expira{" "}
                    {new Date(i.expiresAt).toLocaleDateString()}
                  </span>
                </span>
                <button className="btn" onClick={() => act(() => api("DELETE", endpoints.revokeInvite(i.id)))}>
                  Revogar
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.audit && (
        <section>
          <h2 className="mb-3 font-medium">Atividade recente</h2>
          <ul className="max-h-72 divide-y divide-zinc-800 overflow-auto rounded-xl border border-zinc-800 text-xs">
            {data.audit.map((a, k) => (
              <li key={k} className="flex flex-wrap gap-x-3 px-4 py-2 text-zinc-400">
                <span className="tabular-nums text-zinc-500">{new Date(a.at).toLocaleString()}</span>
                <span className="text-zinc-300">{a.user ?? "sistema"}</span>
                <span>{a.action}</span>
                {a.target && <span className="text-zinc-500">{a.target}</span>}
              </li>
            ))}
            {data.audit.length === 0 && <li className="px-4 py-2 text-zinc-500">Sem atividade.</li>}
          </ul>
        </section>
      )}

      {link && <LinkModal title={link.title} link={link.url} onClose={() => setLink(null)} />}
    </div>
  );
}
