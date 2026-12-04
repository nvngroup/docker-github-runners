import type { NextRequest } from "next/server";
import { createTenant, listTenants } from "@/lib/accounts";
import { platformRoute } from "@/lib/api";
import { tenantCreateSchema } from "@/lib/schema";

export const dynamic = "force-dynamic";

export const GET = () => platformRoute(() => listTenants());

export const POST = (req: NextRequest) =>
  platformRoute(async ({ user }) => createTenant(user, tenantCreateSchema.parse(await req.json())), 201);
