"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { formatMonth } from "@/domain/time";
import { Mark } from "./mark";

const LINKS = [
  ["/", "Statement"],
  ["/exceptions", "Exceptions"],
  ["/trace", "Trace a payment"],
  ["/files", "Files"],
  ["/events", "Live events"],
] as const;

export function Sidebar({ periods }: { periods: string[] }) {
  const pathname = usePathname();
  const router = useRouter();
  const params = useSearchParams();
  const month = params.get("month") ?? periods[0] ?? "";
  const asOf = params.get("asOf") ?? "";

  const scope = (next: { month?: string; asOf?: string }) => {
    const query = new URLSearchParams();
    const values = { month, asOf, ...next };
    if (values.month && values.month !== periods[0]) query.set("month", values.month);
    if (values.asOf) query.set("asOf", values.asOf);
    return query.size ? `?${query}` : "";
  };

  async function signOut() {
    await fetch("/api/session", { method: "DELETE" });
    router.replace("/login");
    router.refresh();
  }

  return (
    <aside className="sidebar">
      <Link href="/" className="brand"><Mark /> Milaan</Link>
      {periods.length > 0 && (
        <div className="scope">
          <label>
            Month
            <select className="field" value={month} onChange={(e) => router.push(`${pathname}${scope({ month: e.target.value, asOf: "" })}`)}>
              {periods.map((p) => <option key={p} value={p}>{formatMonth(p)}</option>)}
            </select>
          </label>
          <label>
            As it stood on
            <input className="field" type="date" value={asOf} min={`${month}-01`} onChange={(e) => router.push(`${pathname}${scope({ asOf: e.target.value })}`)} />
          </label>
        </div>
      )}
      <nav className="nav" aria-label="Main">
        {LINKS.map(([href, label]) => (
          <Link key={href} href={`${href}${scope({})}`} aria-current={pathname === href ? "page" : undefined}>{label}</Link>
        ))}
      </nav>
      <div className="sidebar-foot"><button type="button" className="button plain" onClick={signOut}>Sign out</button></div>
    </aside>
  );
}
