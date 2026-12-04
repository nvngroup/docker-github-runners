import type { NextRequest } from "next/server";
import { revokeInvite } from "@/lib/accounts";
import { platformRoute } from "@/lib/api";

export const DELETE = (_req: NextRequest, { params }: { params: Promise<{ id: string; inviteId: string }> }) =>
  platformRoute(async ({ user }) => {
    const { id, inviteId } = await params;
    await revokeInvite(user, id, inviteId);
  });
