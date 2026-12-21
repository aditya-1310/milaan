import { after } from "next/server";
import { sendDueAlerts } from "@/server/alerts";
import { receiveWebhook } from "@/server/webhooks";

export async function POST(request: Request) {
  try {
    const { status, body } = await receiveWebhook(request, process.env.WEBHOOK_SECRET);
    if (body.result === "applied") after(() => sendDueAlerts());
    return Response.json(body, { status });
  } catch (error) {
    // A 5xx makes the gateway deliver again, which is what we want when our database is down.
    console.error("webhook failed", error);
    return Response.json({ error: "Not recorded, send it again" }, { status: 500 });
  }
}
