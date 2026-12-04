import type { NextRequest } from "next/server";
import { createInvite } from "@/lib/accounts";
import { tenantRoute } from "@/lib/api";
import { inviteSchema } from "@/lib/schema";

export const POST = (req: NextRequest) =>
  tenantRoute(
    "owner",
    async ({ user, tenantId }) => {
      const body = inviteSchema.parse(await req.json());
      return { token: await createInvite(user, tenantId, body.email, body.role) };
    },
    201,
  );
