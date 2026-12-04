import type { NextRequest } from "next/server";
import { listTenants } from "@/lib/accounts";
import { errorMessage, platformStream } from "@/lib/api";
import { listAllRunners, listLegacy } from "@/lib/runners";

export const dynamic = "force-dynamic";

/**
 * Painel da plataforma em tempo real (SSE): `event: snapshot` com `{ tenants, runners, legacy, runnersError }`,
 * o mesmo que GET /api/admin/tenants, /api/admin/runners e /api/admin/legacy. Substitui o polling das três.
 *
 * Docker fora do ar não pode esconder a gestão de tenants: a falha dos runners vai em `runnersError`
 * (listas vazias) e o snapshot segue. Só a falha do banco (tenants) vira `event: fail`.
 */
export const GET = (req: NextRequest) =>
  platformStream(req, async () => {
    const docker = Promise.all([listAllRunners(), listLegacy()]);
    docker.catch(() => {}); // aguardado abaixo; evita "unhandled rejection" se listTenants falhar antes
    const tenants = await listTenants();
    try {
      const [runners, legacy] = await docker;
      return { tenants, runners, legacy, runnersError: null };
    } catch (err) {
      return { tenants, runners: [], legacy: [], runnersError: await errorMessage(err) };
    }
  });
