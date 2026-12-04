import type { NextRequest } from "next/server";
import { deleteUser, patchUser } from "@/lib/accounts";
import { platformRoute } from "@/lib/api";
import { userPatchSchema } from "@/lib/schema";

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = (req: NextRequest, { params }: Ctx) =>
  platformRoute(async ({ user }) => patchUser(user, null, (await params).id, userPatchSchema.parse(await req.json())));

export const DELETE = (_req: NextRequest, { params }: Ctx) =>
  platformRoute(async ({ user }) => {
    await deleteUser(user, null, (await params).id);
  });
