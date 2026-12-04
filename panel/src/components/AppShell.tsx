"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { api } from "@/lib/client";
import { canManageTeam, canReadRunners, isPlatformAdmin } from "@/lib/permissions";
import { ROLE_LABEL, type Role } from "@/lib/schema";

export type ShellUser = { name: string; email: string; role: Role; tenantName: string | null };

export function AppShell({ user, children }: { user: ShellUser; children: React.ReactNode }) {
  const path = usePathname();
  const links = [
    canReadRunners(user.role) && { href: "/", label: "Runners" },
    canManageTeam(user.role) && { href: "/team", label: "Equipe" },
    isPlatformAdmin(user.role) && { href: "/admin", label: "Plataforma" },
  ].filter(Boolean) as { href: string; label: string }[];

  async function logout() {
    await api("POST", "/api/auth/logout");
    window.location.href = "/login";
  }

  return (
    <>
      <header className="border-b border-zinc-800 bg-zinc-950/80">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-6">
            <span className="font-semibold">Runner Panel</span>
            <nav className="flex gap-1">
              {links.map((l) => (
                <Link
                  key={l.href}
                  href={l.href}
                  className={`rounded-md px-3 py-1.5 text-sm ${
                    path === l.href ? "bg-zinc-800 text-white" : "text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  {l.label}
                </Link>
              ))}
            </nav>
          </div>
          <div className="flex items-center gap-3 text-sm">
            <Link href="/account" className="text-right leading-tight hover:text-white">
              <span className="block text-zinc-200">{user.name}</span>
              <span className="block text-xs text-zinc-500">
                {ROLE_LABEL[user.role]}
                {user.tenantName ? ` · ${user.tenantName}` : ""}
              </span>
            </Link>
            <button className="btn" onClick={logout}>
              Sair
            </button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8">{children}</main>
    </>
  );
}
