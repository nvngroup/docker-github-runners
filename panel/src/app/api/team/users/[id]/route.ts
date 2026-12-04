import type { NextRequest } from "next/server";
import { deleteUser, patchUser } from "@/lib/accounts";
import { tenantRoute } from "@/lib/api";
import { userPatchSchema } from "@/lib/schema";

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = (req: NextRequest, { params }: Ctx) =>
  tenantRoute("owner", async ({ user, tenantId }) =>
    patchUser(user, tenantId, (await params).id, userPatchSchema.parse(await req.json())),
  );

export const DELETE = (_req: NextRequest, { params }: Ctx) =>
  tenantRoute("owner", async ({ user, tenantId }) => {
    await deleteUser(user, tenantId, (await params).id);
  });
