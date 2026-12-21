import type { Metadata } from "next";
import { formatInr } from "@/domain/money";
import { formatMonth } from "@/domain/time";
import { getReconciliation } from "@/server/ledger";
import { resolveView, type SearchParams } from "@/server/params";
import { requireSession } from "@/server/session";
import { NoData } from "@/ui/no-data";
import { Worklist } from "@/ui/worklist";

export const metadata: Metadata = { title: "Exceptions" };

export default async function ExceptionsPage({ searchParams }: { searchParams: SearchParams }) {
  await requireSession();
  const { period, asOf } = await resolveView(searchParams);
  if (!period) return <NoData />;
  const { exceptions, coverage } = await getReconciliation(period, asOf);
  const urgent = exceptions.filter((e) => e.priority === "high" && e.review?.status !== "resolved");
  // Ages count to the last day we have evidence for, so they match the files rather than the clock.
  const today = asOf ?? Object.values(coverage).reduce<string>((max, day) => (day && day > max ? day : max), "");

  return (
    <>
      <header className="title-row">
        <div>
          <h1>{urgent.length ? `${urgent.length} urgent exceptions, ${exceptions.length} in all` : `${exceptions.length} exceptions in ${formatMonth(period)}`}</h1>
          <p>
            {urgent.length > 0 && `Start with the ${formatInr(urgent.reduce((sum, e) => sum + e.amount, 0))} marked urgent. `}
            Urgent means a customer is out of pocket, a dispute is still open, or the amount is ₹2,000 or more.
          </p>
        </div>
        <div className="actions"><a className="button" href={`/api/exceptions.csv?period=${period}`} download>Download exceptions.csv</a></div>
      </header>
      <Worklist key={`${period}${asOf}`} period={period} exceptions={exceptions} today={today} />
    </>
  );
}
