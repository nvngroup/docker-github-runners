import type { NextRequest } from "next/server";
import { audit } from "@/lib/accounts";
import { tenantRoute } from "@/lib/api";
import { createRunner, listRunners } from "@/lib/runners";
import { runnerConfigSchema } from "@/lib/schema";

export const dynamic = "force-dynamic";

export const GET = () => tenantRoute("read", ({ tenantId }) => listRunners(tenantId));

// Cria o runner e já o inicia.
export const POST = (req: NextRequest) =>
  tenantRoute(
    "write",
    async ({ user, tenantId }) => {
      const config = runnerConfigSchema.parse(await req.json());
      const view = await createRunner(tenantId, user.id, config);
      await audit(user, "runner.create", config.name);
      return view;
    },
    201,
  );
