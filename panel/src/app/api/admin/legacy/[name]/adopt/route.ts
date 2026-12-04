import type { NextRequest } from "next/server";
import { z } from "zod";
import { audit } from "@/lib/accounts";
import { platformRoute } from "@/lib/api";
import { adoptLegacy } from "@/lib/runners";

export const POST = (req: NextRequest, { params }: { params: Promise<{ name: string }> }) =>
  platformRoute(async ({ user }) => {
    const { name } = await params;
    const { tenantId } = z.object({ tenantId: z.string().uuid() }).parse(await req.json());
    const view = await adoptLegacy(name, tenantId, user.id);
    await audit(user, "admin.legacy.adopt", name, tenantId);
    return view;
  });
