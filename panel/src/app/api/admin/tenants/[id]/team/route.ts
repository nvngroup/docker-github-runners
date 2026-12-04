import type { NextRequest } from "next/server";
import { listInvites, listUsers } from "@/lib/accounts";
import { platformRoute } from "@/lib/api";

export const dynamic = "force-dynamic";

export const GET = (_req: NextRequest, { params }: { params: Promise<{ id: string }> }) =>
  platformRoute(async () => {
    const { id } = await params;
    return { users: await listUsers(id), invites: await listInvites(id) };
  });
