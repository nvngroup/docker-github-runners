import { userRoute } from "@/lib/api";
import { tenantUsage } from "@/lib/runners";
import { MAX_SCALE } from "@/lib/schema";

export const dynamic = "force-dynamic";

export const GET = () =>
  userRoute(async ({ user }) => ({
    user,
    maxScale: MAX_SCALE,
    quota: user.tenantId ? await tenantUsage(user.tenantId) : null,
  }));
