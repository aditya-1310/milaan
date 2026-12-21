import "server-only";
import { formatInr } from "@/domain/money";
import { formatMonth } from "@/domain/time";
import { queueAlert, sendDueAlerts } from "./alerts";
import { forgetOldFailures } from "./auth";
import { getReconciliation, listPeriods } from "./ledger";

/** Queues the month's position and returns its key. The key holds the figures, so an unchanged month is not announced twice. */
export async function queueSummary(period: string, trigger: string): Promise<string> {
  const { walk, exceptions } = await getReconciliation(period);
  const open = exceptions.filter((e) => e.review?.status !== "resolved");
  const key = `summary:${period}:${open.length}:${walk.received}:${walk.missing}:${trigger}`;
  await queueAlert(
    key,
    `${formatMonth(period)}: ${formatInr(walk.missing)} missing`,
    `${formatInr(walk.received)} received, ${formatInr(walk.inTransitGateway + walk.inTransitCod)} on its way. ${open.length} exceptions need work, ${open.filter((e) => e.priority === "high").length} of them urgent.`,
  );
  return key;
}

export async function runDaily() {
  await forgetOldFailures();
  const [latest] = await listPeriods();
  if (latest) await queueSummary(latest, "daily");
  return sendDueAlerts(20);
}
