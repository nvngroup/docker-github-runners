import type { NextRequest } from "next/server";
import { deleteTenant, updateTenant } from "@/lib/accounts";
import { platformRoute } from "@/lib/api";
import { tenantPatchSchema } from "@/lib/schema";

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = (req: NextRequest, { params }: Ctx) =>
  platformRoute(async ({ user }) => updateTenant(user, (await params).id, tenantPatchSchema.parse(await req.json())));

export const DELETE = (_req: NextRequest, { params }: Ctx) =>
  platformRoute(async ({ user }) => {
    await deleteTenant(user, (await params).id);
  });
