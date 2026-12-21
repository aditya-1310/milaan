import { recentAlerts } from "@/server/alerts";
import { clearWebhooks } from "@/server/imports";
import { authorised } from "@/server/session";
import { recentEvents, webhookStats } from "@/server/webhooks";

export const GET = authorised(async () => {
  const [stats, events, alerts] = await Promise.all([webhookStats(), recentEvents(), recentAlerts()]);
  return Response.json({ stats, events, alerts });
});

export const DELETE = authorised(async () => {
  await clearWebhooks();
  return Response.json({ ok: true });
});
