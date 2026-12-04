import { AppShell } from "@/components/AppShell";
import { Dashboard } from "@/components/Dashboard";
import { requirePage } from "@/lib/guard";

export const dynamic = "force-dynamic";

export default async function Home() {
  const user = await requirePage("tenant"); // admin da plataforma é redirecionado para /admin
  return (
    <AppShell user={user}>
      <Dashboard role={user.role} />
    </AppShell>
  );
}
