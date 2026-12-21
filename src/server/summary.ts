import "server-only";
import { formatInr } from "@/domain/money";
import { formatMonth } from "@/domain/time";
import { queueAlert, sendDueAlerts } from "./alerts";
import { getReconciliation, listPeriods } from "./ledger";

/** Queues the month's position. The key holds the figures, so an unchanged month is not announced twice. */
export async function queueSummary(period: string, trigger: string): Promise<void> {
  const { walk, exceptions } = await getReconciliation(period);
  const open = exceptions.filter((e) => e.review?.status !== "resolved");
  await queueAlert(
    `summary:${period}:${open.length}:${walk.received}:${walk.missing}:${trigger}`,
    `${formatMonth(period)}: ${formatInr(walk.missing)} missing`,
    `${formatInr(walk.received)} received, ${formatInr(walk.inTransitGateway + walk.inTransitCod)} on its way. ${open.length} exceptions need work, ${open.filter((e) => e.priority === "high").length} of them urgent.`,
  );
}

export async function runDaily() {
  const [latest] = await listPeriods();
  if (latest) await queueSummary(latest, "daily");
  return sendDueAlerts(20);
}
