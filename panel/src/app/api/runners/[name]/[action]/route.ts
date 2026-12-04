import type { NextRequest } from "next/server";
import { audit } from "@/lib/accounts";
import { tenantRoute } from "@/lib/api";
import { HttpError } from "@/lib/errors";
import { runnerAction } from "@/lib/runners";
import { RUNNER_ACTIONS, type RunnerAction } from "@/lib/schema";

export const dynamic = "force-dynamic";

export const POST = (
  _req: NextRequest,
  { params }: { params: Promise<{ name: string; action: string }> },
) =>
  tenantRoute("write", async ({ user, tenantId }) => {
    const { name, action } = await params;
    if (!(RUNNER_ACTIONS as readonly string[]).includes(action))
      throw new HttpError(422, `Ação desconhecida: ${action}`);
    const view = await runnerAction(tenantId, name, action as RunnerAction);
    await audit(user, `runner.${action}`, name);
    return view;
  });
