import type { NextRequest } from "next/server";
import { changePassword } from "@/lib/accounts";
import { userRoute } from "@/lib/api";
import { SESSION_COOKIE } from "@/lib/auth";
import { changePasswordSchema } from "@/lib/schema";

export const POST = (req: NextRequest) =>
  userRoute(async ({ user }) => {
    const body = changePasswordSchema.parse(await req.json());
    await changePassword(user, body.currentPassword, body.newPassword, req.cookies.get(SESSION_COOKIE)?.value);
    return { ok: true };
  });
