import { sendDueAlerts, wasSent } from "@/server/alerts";
import { periodSchema } from "@/server/params";
import { authorised } from "@/server/session";
import { queueSummary } from "@/server/summary";

export const POST = authorised(async (request) => {
  const period = periodSchema.safeParse(new URL(request.url).searchParams.get("period"));
  if (!period.success) return Response.json({ error: "Use ?period=YYYY-MM" }, { status: 400 });
  // A person pressing the button wants it sent now, even if nothing has changed. Once a minute is enough.
  const key = await queueSummary(period.data, `manual-${Math.floor(Date.now() / 60_000)}`);
  await sendDueAlerts();
  return (await wasSent(key)) ? Response.json({ ok: true }) : Response.json({ error: "The alert service did not answer. The alert is saved and will be tried again." }, { status: 502 });
});
