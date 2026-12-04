import type { NextRequest } from "next/server";
import { createReset } from "@/lib/accounts";
import { platformRoute } from "@/lib/api";

export const POST = (_req: NextRequest, { params }: { params: Promise<{ id: string }> }) =>
  platformRoute(async ({ user }) => ({ token: await createReset(user, null, (await params).id) }));
