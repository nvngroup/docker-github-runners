import type { NextRequest } from "next/server";
import { audit } from "@/lib/accounts";
import { platformRoute } from "@/lib/api";
import { deleteRunner } from "@/lib/runners";

export const DELETE = (_req: NextRequest, { params }: { params: Promise<{ tenantId: string; name: string }> }) =>
  platformRoute(async ({ user }) => {
    const { tenantId, name } = await params;
    await deleteRunner(tenantId, name);
    await audit(user, "admin.runner.delete", name, tenantId);
  });
