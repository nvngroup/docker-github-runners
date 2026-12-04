import type { NextRequest } from "next/server";
import { tenantRoute } from "@/lib/api";
import { runnerLogs } from "@/lib/runners";

export const dynamic = "force-dynamic";

export const GET = (req: NextRequest, { params }: { params: Promise<{ name: string }> }) =>
  tenantRoute("read", async ({ tenantId }) => {
    const q = req.nextUrl.searchParams;
    const tail = Math.min(Math.max(Number(q.get("tail")) || 300, 1), 2000);
    const instance = Number(q.get("instance")) || 1;
    const source = q.get("source") === "dind" ? "dind" : "runner";
    return { logs: await runnerLogs(tenantId, (await params).name, instance, tail, source) };
  });
