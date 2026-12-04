import { AccountForm } from "@/components/AccountForm";
import { AppShell } from "@/components/AppShell";
import { requirePage } from "@/lib/guard";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const user = await requirePage();
  return (
    <AppShell user={user}>
      <AccountForm email={user.email} />
    </AppShell>
  );
}
