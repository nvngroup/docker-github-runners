import type { NextRequest } from "next/server";
import { audit } from "@/lib/accounts";
import { tenantRoute } from "@/lib/api";
import { deleteRunner, getRunner, updateRunner } from "@/lib/runners";
import { runnerConfigSchema } from "@/lib/schema";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ name: string }> };

export const GET = (_req: NextRequest, { params }: Ctx) =>
  tenantRoute("read", async ({ tenantId }) => getRunner(tenantId, (await params).name));

export const PUT = (req: NextRequest, { params }: Ctx) =>
  tenantRoute("write", async ({ user, tenantId }) => {
    const { name } = await params;
    const view = await updateRunner(tenantId, name, runnerConfigSchema.parse(await req.json()));
    await audit(user, "runner.update", name);
    return view;
  });

export const DELETE = (_req: NextRequest, { params }: Ctx) =>
  tenantRoute("write", async ({ user, tenantId }) => {
    const { name } = await params;
    await deleteRunner(tenantId, name);
    await audit(user, "runner.delete", name);
  });
