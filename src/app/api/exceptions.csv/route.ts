import { toCsv } from "@/domain/export";
import { getReconciliation } from "@/server/ledger";
import { periodSchema } from "@/server/params";
import { authorised } from "@/server/session";

/** Always the whole month as of the latest evidence, whatever is filtered on screen. */
export const GET = authorised(async (request) => {
  const period = periodSchema.safeParse(new URL(request.url).searchParams.get("period"));
  if (!period.success) return Response.json({ error: "Use ?period=YYYY-MM" }, { status: 400 });
  const { exceptions } = await getReconciliation(period.data);
  return new Response(toCsv(exceptions), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="exceptions.csv"' },
  });
});
