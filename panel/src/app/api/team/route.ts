import { listAudit, listInvites, listUsers } from "@/lib/accounts";
import { tenantRoute } from "@/lib/api";

export const dynamic = "force-dynamic";

export const GET = () =>
  tenantRoute("owner", async ({ tenantId }) => ({
    users: await listUsers(tenantId),
    invites: await listInvites(tenantId),
    audit: await listAudit(tenantId),
  }));
