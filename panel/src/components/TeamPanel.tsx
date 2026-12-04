"use client";

import { TeamManager } from "./TeamManager";

export function TeamPanel({ meId }: { meId: string }) {
  return (
    <div>
      <h1 className="mb-6 text-xl font-semibold">Equipe</h1>
      <TeamManager
        meId={meId}
        endpoints={{
          load: "/api/team",
          invite: "/api/team/invites",
          revokeInvite: (id) => `/api/team/invites/${id}`,
          userBase: "/api/team/users",
        }}
      />
    </div>
  );
}
