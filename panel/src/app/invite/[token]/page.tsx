"use client";

import { use, useEffect, useState } from "react";
import { ErrorBox, Field } from "@/components/ui";
import { api } from "@/lib/client";
import { ROLE_LABEL, type TenantRole } from "@/lib/schema";

type Peek = { kind: "invite" | "reset"; email: string; role: TenantRole | null; tenantName: string };

export default function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [peek, setPeek] = useState<Peek | null>(null);
  const [invalid, setInvalid] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Peek>("GET", `/api/invites/${token}`).then((r) =>
      r.ok ? setPeek(r.data) : setInvalid(r.error ?? "Convite inválido"),
    );
  }, [token]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setFields({});
    const res = await api("POST", `/api/invites/${token}`, {
      name: peek?.kind === "invite" ? name : undefined,
      password,
    });
    if (res.ok) {
      window.location.href = "/";
      return;
    }
    setError(res.error ?? "Falha");
    setFields(res.fields ?? {});
    setBusy(false);
  }

  return (
    <main className="grid min-h-screen place-items-center px-4">
      <div className="w-full max-w-sm space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h1 className="text-lg font-semibold">Runner Panel</h1>
        {invalid ? (
          <p className="text-sm text-red-400">{invalid}. Peça um novo link ao administrador.</p>
        ) : !peek ? (
          <p className="text-sm text-zinc-400">Carregando…</p>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <p className="text-sm text-zinc-400">
              {peek.kind === "invite" ? (
                <>
                  Você foi convidado para <b className="text-zinc-200">{peek.tenantName}</b> como{" "}
                  <b className="text-zinc-200">{peek.role ? ROLE_LABEL[peek.role] : ""}</b>.
                </>
              ) : (
                <>
                  Defina uma nova senha para entrar em <b className="text-zinc-200">{peek.tenantName}</b>.
                </>
              )}
            </p>
            <Field label="E-mail">
              <input className="input" value={peek.email} disabled />
            </Field>
            {peek.kind === "invite" && (
              <Field label="Seu nome" error={fields.name}>
                <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
              </Field>
            )}
            <Field label="Senha" hint="Mínimo de 10 caracteres" error={fields.password}>
              <input
                className="input"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            {error && !Object.keys(fields).length && <ErrorBox>{error}</ErrorBox>}
            <button
              className="btn btn-primary w-full"
              disabled={busy || !password || (peek.kind === "invite" && !name.trim())}
            >
              {busy ? "Salvando…" : peek.kind === "invite" ? "Criar conta e entrar" : "Salvar senha e entrar"}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
