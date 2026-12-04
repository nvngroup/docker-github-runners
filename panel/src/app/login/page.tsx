"use client";

import { useState } from "react";
import { api } from "@/lib/client";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await api("POST", "/api/auth/login", { email, password });
    if (res.ok) {
      window.location.href = "/"; // recarrega para a sessão valer em toda a árvore
      return;
    }
    setError(res.error ?? "Falha ao entrar");
    setBusy(false);
  }

  return (
    <main className="grid min-h-screen place-items-center px-4">
      <form
        onSubmit={submit}
        className="w-full max-w-sm space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6"
      >
        <h1 className="text-lg font-semibold">Runner Panel</h1>
        <input
          type="email"
          autoFocus
          autoComplete="username"
          placeholder="E-mail"
          className="input"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <input
          type="password"
          autoComplete="current-password"
          placeholder="Senha"
          className="input"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {error && <p className="text-sm text-red-400">{error}</p>}
        <button className="btn btn-primary w-full" disabled={busy || !email || !password}>
          {busy ? "Entrando…" : "Entrar"}
        </button>
      </form>
    </main>
  );
}
