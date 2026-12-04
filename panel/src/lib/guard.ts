import { redirect } from "next/navigation";
import { getSession, type SessionUser } from "./auth";
import { canManageTeam, isPlatformAdmin } from "./permissions";

/** Para páginas (server components): garante sessão válida e papel, senão redireciona. */
export async function requirePage(need: "any" | "tenant" | "owner" | "platform" = "any"): Promise<SessionUser> {
  const user = await getSession();
  if (!user) redirect("/login");
  if (need === "tenant" && isPlatformAdmin(user.role)) redirect("/admin");
  if (need === "owner" && !canManageTeam(user.role)) redirect("/");
  if (need === "platform" && !isPlatformAdmin(user.role)) redirect("/");
  return user;
}
