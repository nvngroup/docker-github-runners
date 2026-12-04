import { userRoute } from "@/lib/api";

export const dynamic = "force-dynamic";

export const GET = () => userRoute(async ({ user }) => user);
