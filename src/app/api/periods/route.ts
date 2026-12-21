import { listPeriods } from "@/server/ledger";
import { authorised } from "@/server/session";

export const GET = authorised(async () => Response.json({ periods: await listPeriods() }));
