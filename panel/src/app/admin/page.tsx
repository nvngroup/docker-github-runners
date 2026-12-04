import { AdminPanel } from "@/components/AdminPanel";
import { AppShell } from "@/components/AppShell";
import { requirePage } from "@/lib/guard";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const user = await requirePage("platform");
  return (
    <AppShell user={user}>
      <AdminPanel meId={user.id} />
    </AppShell>
  );
}
