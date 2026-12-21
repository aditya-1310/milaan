import { Suspense } from "react";
import { after } from "next/server";
import { sendDueAlerts } from "@/server/alerts";
import { listPeriods } from "@/server/ledger";
import { requireSession } from "@/server/session";
import { Sidebar } from "@/ui/sidebar";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  await requireSession();
  const periods = await listPeriods();
  // The free plan allows one scheduled run a day, so opening the app also retries alerts that did not go out.
  after(() => sendDueAlerts());
  return (
    <div className="shell">
      <Suspense><Sidebar periods={periods} /></Suspense>
      <main className="canvas">{children}</main>
    </div>
  );
}
