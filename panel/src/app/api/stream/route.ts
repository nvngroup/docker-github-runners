import type { NextRequest } from "next/server";
import { tenantStream } from "@/lib/api";
import { listRunners, tenantUsage } from "@/lib/runners";
import { MAX_SCALE } from "@/lib/schema";

export const dynamic = "force-dynamic";

/**
 * Dashboard em tempo real (SSE): `event: snapshot` com `{ runners, meta }` — o mesmo que GET /api/runners
 * e GET /api/meta — sempre que algo muda. Substitui o polling das duas rotas.
 */
export const GET = (req: NextRequest) =>
  tenantStream(req, "read", async ({ user, tenantId }) => {
    const [runners, quota] = await Promise.all([listRunners(tenantId), tenantUsage(tenantId)]);
    return { runners, meta: { user, maxScale: MAX_SCALE, quota } };
  });
