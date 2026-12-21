import { trace } from "@/domain/trace";
import { getFacts } from "@/server/ledger";
import { periodSchema } from "@/server/params";
import { authorised } from "@/server/session";

export const GET = authorised(async (request) => {
  const query = new URL(request.url).searchParams;
  const period = periodSchema.safeParse(query.get("period"));
  const q = query.get("q")?.slice(0, 200) ?? "";
  if (!period.success || !q.trim()) return Response.json({ error: "Use ?period=YYYY-MM&q=<reference>" }, { status: 400 });
  const { facts, result } = await getFacts(period.data);
  const found = trace(facts, result.inferred, period.data, q);
  return found ? Response.json(found) : Response.json({ error: `Nothing matches "${q}" in this month` }, { status: 404 });
});
