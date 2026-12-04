import type { NextRequest } from "next/server";
import { createInvite } from "@/lib/accounts";
import { platformRoute } from "@/lib/api";
import { inviteSchema } from "@/lib/schema";

export const POST = (req: NextRequest, { params }: { params: Promise<{ id: string }> }) =>
  platformRoute(async ({ user }) => {
    const body = inviteSchema.parse(await req.json());
    return { token: await createInvite(user, (await params).id, body.email, body.role) };
  }, 201);
