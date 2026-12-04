import { platformRoute } from "@/lib/api";
import { listAllRunners } from "@/lib/runners";

export const dynamic = "force-dynamic";

export const GET = () => platformRoute(() => listAllRunners());
