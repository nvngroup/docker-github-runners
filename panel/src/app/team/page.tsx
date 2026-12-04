import { AppShell } from "@/components/AppShell";
import { TeamPanel } from "@/components/TeamPanel";
import { requirePage } from "@/lib/guard";

export const dynamic = "force-dynamic";

export default async function TeamPage() {
  const user = await requirePage("owner");
  return (
    <AppShell user={user}>
      <TeamPanel meId={user.id} />
    </AppShell>
  );
}
