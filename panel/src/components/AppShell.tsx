"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client";
import { canManageTeam, canReadRunners, isPlatformAdmin } from "@/lib/permissions";
import { ROLE_LABEL, type Role } from "@/lib/schema";

export type ShellUser = { name: string; email: string; role: Role; tenantName: string | null };

type NavLink = { href: string; label: string; icon: React.ReactNode };

const iconProps = {
  width: 16,
  height: 16,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

const HomeIcon = (
  <svg {...iconProps}>
    <path d="M3 10.5 12 3l9 7.5" />
    <path d="M5 9.5V21h14V9.5" />
  </svg>
);
const TeamIcon = (
  <svg {...iconProps}>
    <circle cx="9" cy="8" r="3.5" />
    <path d="M2.5 20a6.5 6.5 0 0 1 13 0" />
    <path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6.5 6.5 0 0 1 3.5 6" />
  </svg>
);
const PlatformIcon = (
  <svg {...iconProps}>
    <rect x="3" y="4" width="18" height="7" rx="1.5" />
    <rect x="3" y="13" width="18" height="7" rx="1.5" />
    <path d="M7 7.5h.01M7 16.5h.01" />
  </svg>
);

function Logo() {
  return (
    <Link href="/" className="flex shrink-0 items-center gap-2.5" aria-label="Runner Panel — início">
      <span className="grid h-9 w-9 place-items-center rounded-lg bg-zinc-950 ring-1 ring-white/10">
        <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden>
          <defs>
            <linearGradient id="logo-grad" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#6366f1" />
              <stop offset="1" stopColor="#2dd4bf" />
            </linearGradient>
          </defs>
          <path
            d="M5 7l5 5-5 5M13 17h6"
            fill="none"
            stroke="url(#logo-grad)"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
      <span className="text-xl font-bold tracking-tight text-white">
        Runner<span className="text-teal-400">Panel</span>
      </span>
    </Link>
  );
}

function UserMenu({ user }: { user: ShellUser }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function logout() {
    await api("POST", "/api/auth/logout");
    window.location.href = "/login";
  }

  const initial = (user.name.trim()[0] ?? "?").toUpperCase();

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Menu de ${user.name}`}
        className="grid h-12 w-12 place-items-center rounded-full bg-indigo-950 text-lg font-semibold text-white ring-1 ring-white/15 transition hover:ring-teal-400/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-400"
      >
        {initial}
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-50 mt-2 w-64 overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900 shadow-xl shadow-black/40"
        >
          <div className="border-b border-zinc-800 px-4 py-3">
            <p className="truncate text-sm font-medium text-zinc-100">{user.name}</p>
            <p className="truncate text-xs text-zinc-500">{user.email}</p>
            <p className="mt-1 text-xs text-teal-400">
              {ROLE_LABEL[user.role]}
              {user.tenantName ? ` · ${user.tenantName}` : ""}
            </p>
          </div>
          <Link
            href="/account"
            role="menuitem"
            onClick={() => setOpen(false)}
            className="block px-4 py-2.5 text-sm text-zinc-300 hover:bg-zinc-800 hover:text-white"
          >
            Minha conta
          </Link>
          <button
            type="button"
            role="menuitem"
            onClick={logout}
            className="block w-full px-4 py-2.5 text-left text-sm text-red-400 hover:bg-zinc-800 hover:text-red-300"
          >
            Sair
          </button>
        </div>
      )}
    </div>
  );
}

export function AppShell({ user, children }: { user: ShellUser; children: React.ReactNode }) {
  const path = usePathname();
  const links = [
    canReadRunners(user.role) && { href: "/", label: "Runners", icon: HomeIcon },
    canManageTeam(user.role) && { href: "/team", label: "Equipe", icon: TeamIcon },
    isPlatformAdmin(user.role) && { href: "/admin", label: "Plataforma", icon: PlatformIcon },
  ].filter(Boolean) as NavLink[];

  return (
    <>
      <header className="sticky top-0 z-40 border-b border-white/5 bg-[#1a1a1a]/95 backdrop-blur">
        <div className="flex h-[72px] items-center gap-6 px-4 sm:gap-10 sm:px-9">
          <Logo />

          <nav className="-mb-px flex min-w-0 flex-1 items-center gap-1 overflow-x-auto sm:gap-4">
            {links.map((l) => {
              const active = path === l.href;
              return (
                <Link
                  key={l.href}
                  href={l.href}
                  aria-current={active ? "page" : undefined}
                  className={`relative flex shrink-0 items-center gap-1.5 px-3 py-6 text-sm font-bold uppercase tracking-wider transition-colors ${
                    active ? "text-white" : "text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  {active && l.icon}
                  {l.label}
                  {active && (
                    <span className="absolute bottom-3 left-1/2 h-[3px] w-5 -translate-x-1/2 rounded-full bg-teal-400" />
                  )}
                </Link>
              );
            })}
          </nav>

          <UserMenu user={user} />
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8">{children}</main>
    </>
  );
}
