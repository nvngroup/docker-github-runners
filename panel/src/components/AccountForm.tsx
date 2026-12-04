"use client";

import { useState } from "react";
import { api } from "@/lib/client";
import { ErrorBox, Field } from "./ui";

export function AccountForm({ email }: { email: string }) {
  const [currentPassword, setCurrent] = useState("");
  const [newPassword, setNew] = useState("");
  const [error, setError] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setFields({});
    setDone(false);
    const res = await api("POST", "/api/auth/password", { currentPassword, newPassword });
    if (res.ok) {
      setDone(true);
      setCurrent("");
      setNew("");
    } else {
      setError(res.error ?? "Falha");
      setFields(res.fields ?? {});
    }
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="max-w-md space-y-4">
      <h1 className="text-xl font-semibold">Minha conta</h1>
      <p className="text-sm text-zinc-400">{email}</p>
      <Field label="Senha atual" error={fields.currentPassword}>
        <input
          className="input"
          type="password"
          autoComplete="current-password"
          value={currentPassword}
          onChange={(e) => setCurrent(e.target.value)}
        />
      </Field>
      <Field
        label="Nova senha"
        hint="Mínimo de 10 caracteres. As outras sessões serão encerradas."
        error={fields.newPassword}
      >
        <input
          className="input"
          type="password"
          autoComplete="new-password"
          value={newPassword}
          onChange={(e) => setNew(e.target.value)}
        />
      </Field>
      {error && !Object.keys(fields).length && <ErrorBox>{error}</ErrorBox>}
      {done && <p className="text-sm text-emerald-400">Senha alterada.</p>}
      <button className="btn btn-primary" disabled={busy || !currentPassword || !newPassword}>
        Alterar senha
      </button>
    </form>
  );
}
