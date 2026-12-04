import type { Role } from "./schema";

/** Regras de acesso; o servidor SEMPRE valida, a interface só usa isto para esconder botões. */
export const canReadRunners = (r: Role) => r !== "platform_admin";
export const canWriteRunners = (r: Role) => r === "owner" || r === "operator";
export const canManageTeam = (r: Role) => r === "owner";
export const isPlatformAdmin = (r: Role) => r === "platform_admin";
