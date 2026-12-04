import type { NextRequest } from "next/server";
import { createReset } from "@/lib/accounts";
import { tenantRoute } from "@/lib/api";

export const POST = (_req: NextRequest, { params }: { params: Promise<{ id: string }> }) =>
  tenantRoute("owner", async ({ user, tenantId }) => ({
    token: await createReset(user, tenantId, (await params).id),
  }));
