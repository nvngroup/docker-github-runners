import { platformRoute } from "@/lib/api";
import { listLegacy } from "@/lib/runners";

export const dynamic = "force-dynamic";

export const GET = () => platformRoute(() => listLegacy());
