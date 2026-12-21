import { getReconciliation } from "@/server/ledger";
import { daySchema, periodSchema } from "@/server/params";
import { authorised } from "@/server/session";

export const GET = authorised(async (request) => {
  const query = new URL(request.url).searchParams;
  const period = periodSchema.safeParse(query.get("period"));
  const asOf = daySchema.optional().safeParse(query.get("asOf") ?? undefined);
  if (!period.success || !asOf.success) return Response.json({ error: "Use ?period=YYYY-MM, and optionally &asOf=YYYY-MM-DD" }, { status: 400 });
  return Response.json(await getReconciliation(period.data, asOf.data));
});
