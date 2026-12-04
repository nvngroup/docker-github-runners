import type { NextRequest } from "next/server";
import { revokeInvite } from "@/lib/accounts";
import { tenantRoute } from "@/lib/api";

export const DELETE = (_req: NextRequest, { params }: { params: Promise<{ id: string }> }) =>
  tenantRoute("owner", async ({ user, tenantId }) => {
    await revokeInvite(user, tenantId, (await params).id);
  });
