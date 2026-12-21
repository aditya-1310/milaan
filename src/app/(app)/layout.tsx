import { Suspense } from "react";
import { listPeriods } from "@/server/ledger";
import { requireSession } from "@/server/session";
import { Sidebar } from "@/ui/sidebar";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  await requireSession();
  const periods = await listPeriods();
  return (
    <div className="shell">
      <Suspense><Sidebar periods={periods} /></Suspense>
      <main className="canvas">{children}</main>
    </div>
  );
}
