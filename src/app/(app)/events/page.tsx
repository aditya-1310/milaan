import type { Metadata } from "next";
import { headers } from "next/headers";
import { recentAlerts } from "@/server/alerts";
import { requireSession } from "@/server/session";
import { recentEvents, webhookStats } from "@/server/webhooks";
import { LiveEvents } from "@/ui/live-events";

export const metadata: Metadata = { title: "Live events" };

export default async function EventsPage() {
  await requireSession();
  const [stats, events, alerts, h] = await Promise.all([webhookStats(), recentEvents(), recentAlerts(), headers()]);
  const origin = `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host")}`;
  const topic = process.env.NTFY_TOPIC;
  // Dates cross to the browser as text, the same way the polling endpoint sends them.
  const initial = JSON.parse(JSON.stringify({ stats, events, alerts }));
  return <LiveEvents initial={initial} endpoint={`${origin}/webhooks/payments`} alertsUrl={topic ? `https://ntfy.sh/${topic}` : null} />;
}
