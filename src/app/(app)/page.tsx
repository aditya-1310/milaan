import Link from "next/link";
import { dailyReceipts } from "@/domain/daily";
import { formatInr } from "@/domain/money";
import type { Walk } from "@/domain/reconcile";
import { RULES, type ExceptionType, type Group } from "@/domain/rules";
import { formatDate, formatMonth } from "@/domain/time";
import { getFacts, getReconciliation, type ReviewedException } from "@/server/ledger";
import { resolveView, type SearchParams } from "@/server/params";
import { requireSession } from "@/server/session";
import { DaysChart } from "@/ui/days-chart";
import { NoData } from "@/ui/no-data";
import { PostButton } from "@/ui/post-button";

const GROUPS: [Group, string, string][] = [
  ["missing", "Missing from our bank", "Chase these"],
  ["held", "Not ours to keep", "Give back, or find the owner"],
  ["taken", "Taken back from us", "Contest or write off"],
];

const total = (exceptions: ReviewedException[]) => exceptions.reduce((sum, e) => sum + e.amount, 0);

export default async function StatementPage({ searchParams }: { searchParams: SearchParams }) {
  await requireSession();
  const { period, asOf } = await resolveView(searchParams);
  if (!period) return <NoData />;
  const [{ walk, exceptions, cleared, coverage, orderCount }, { facts, result }] = await Promise.all([
    getReconciliation(period, asOf),
    getFacts(period, asOf),
  ]);
  const month = formatMonth(period);
  const held = total(exceptions.filter((e) => e.group === "held"));
  const days = dailyReceipts(facts, result.exceptions, period).filter((d) => !asOf || d.date <= asOf);
  const scope = { month: period, ...(asOf && { asOf }) };
  const worklist = (type?: ExceptionType) => `/exceptions?${new URLSearchParams({ ...scope, ...(type && { type }) })}`;
  const evidence = [
    ["Customer payments", coverage.payments],
    ["Razorpay payouts", coverage.razorpay],
    ["Cashfree payouts", coverage.cashfree],
    ["Courier remittances", coverage.cod],
    ["Bank statement", coverage.bank],
  ] as const;

  return (
    <>
      <header className="title-row">
        <div>
          <h1>{walk.missing > 0 ? `${formatInr(walk.missing)} of ${month}’s money is missing` : `Nothing is missing from ${month}`}</h1>
          <p>
            {asOf && `As it stood on ${formatDate(asOf)}. `}
            {formatInr(walk.received)} is in the bank and {formatInr(walk.inTransitGateway + walk.inTransitCod)} is on its way.
            {held > 0 && ` You are also holding ${formatInr(held)} that belongs to customers or has no known owner.`}
          </p>
        </div>
        <div className="actions">
          <PostButton url={`/api/alerts?period=${period}`} label="Send summary alert" done="Summary sent" />
          <a className="button" href={`/api/exceptions.csv?period=${period}`} download>Download exceptions.csv</a>
          <Link className="button primary" href={worklist()}>Work through {exceptions.length} exceptions</Link>
        </div>
      </header>

      <div className="grid">
        <section className="card span-7" aria-labelledby="statement">
          <div className="card-head">
            <h2 id="statement">Where {month}&rsquo;s money went</h2>
            <span className="muted small num">{orderCount.toLocaleString("en-IN")} orders</span>
          </div>
          <SplitBar walk={walk} />
          <Statement walk={walk} />
        </section>

        <section className="card span-5" aria-labelledby="work">
          <div className="card-head"><h2 id="work">What needs doing</h2></div>
          {exceptions.length === 0 && <p className="muted">Nothing needs attention.</p>}
          {GROUPS.map(([group, title, note]) => {
            const inGroup = exceptions.filter((e) => e.group === group);
            return inGroup.length > 0 && <WorkGroup key={group} title={title} note={note} exceptions={inGroup} link={worklist} />;
          })}
        </section>

        {days.length > 0 && <section className="card span-12"><DaysChart days={days} /></section>}

        <section className="card span-7" aria-labelledby="cleared">
          <div className="card-head"><h2 id="cleared">Checked, and not a problem</h2></div>
          {cleared.length === 0 && <p className="muted">Nothing looked odd.</p>}
          <ul className="facts">
            {cleared.map((c) => (
              <li key={c.code}>
                <span>{c.label}</span>
                <span className="num"><strong>{c.count}</strong>{c.amount > 0 && <span className="muted">, {formatInr(c.amount)}</span>}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="card span-5" aria-labelledby="evidence">
          <div className="card-head"><h2 id="evidence">How far our evidence reaches</h2><Link className="small" href="/files">Add files</Link></div>
          <ul className="facts">
            {evidence.map(([label, day]) => (
              <li key={label}><span>{label}</span><span className="num">{day ? formatDate(day) : <span className="muted">Not loaded</span>}</span></li>
            ))}
          </ul>
          <p className="small muted" style={{ marginTop: 14 }}>Nothing is called late beyond these dates.</p>
        </section>
      </div>
    </>
  );
}

function SplitBar({ walk }: { walk: Walk }) {
  const parts = [
    { label: "In the bank", amount: walk.received, fill: "fill-received" },
    { label: "On its way", amount: walk.inTransitGateway + walk.inTransitCod, fill: "fill-transit" },
    { label: "Waiting for files", amount: walk.awaitingData, fill: "fill-waiting" },
    { label: "Missing", amount: walk.missing, fill: "fill-missing" },
  ].filter((p) => p.amount > 0);
  const whole = parts.reduce((sum, p) => sum + p.amount, 0);
  if (!whole) return null;
  return (
    <>
      <div className="split-bar" aria-hidden="true">{parts.map((p) => <span key={p.label} className={p.fill} style={{ flex: p.amount }} />)}</div>
      <div className="keys">
        {parts.map((p) => (
          <span key={p.label} className="key"><i className={p.fill} /> {p.label} <strong className="num">{((p.amount / whole) * 100).toFixed(1)}%</strong></span>
        ))}
      </div>
    </>
  );
}

function Line({ label, amount, note, tone }: { label: string; amount: number; note?: string; tone?: string }) {
  if (amount === 0) return null;
  return (
    <tr>
      <th scope="row">{label}{note && <small>{note}</small>}</th>
      <td className={`num ${tone ?? ""}`}>{formatInr(amount)}</td>
    </tr>
  );
}

function Statement({ walk }: { walk: Walk }) {
  return (
    <table className="statement">
      <caption className="visually-hidden">What should have reached the bank, and where it is</caption>
      <tbody>
        <Line label="Orders placed" amount={walk.expected} note="Everything customers agreed to pay" />
        <Line label="Collected on top" amount={walk.extraCollected} note="Double charges, and payments with no order" />
        <Line label="For orders from a month not loaded" amount={walk.carriedIn} />
        <Line label="Gateway fees and GST" amount={-walk.fees} />
        <Line label="Refunds to customers" amount={-walk.refunds} />
        <Line label="Customer disputes" amount={-walk.chargebacks} note="Deducted from payouts so far" />
        <tr className="total"><th scope="row">Should reach the bank</th><td className="num">{formatInr(walk.shouldReachBank)}</td></tr>
      </tbody>
      <tbody>
        <Line label="In the bank" amount={walk.received} note="Matched to a line on the bank statement" tone="tone-received" />
        <Line label="Gateway payouts on their way" amount={walk.inTransitGateway} tone="tone-transit" />
        <Line label="Courier cash on its way" amount={walk.inTransitCod} note="Within 10 days of delivery" tone="tone-transit" />
        <Line label="Waiting for files" amount={walk.awaitingData} note="No payment report covers these orders yet" />
        <Line label="Missing" amount={walk.missing} note="Every rupee of this is explained in Exceptions" tone="tone-missing" />
        <tr className="proof"><th scope="row">Left unexplained</th><td className="num">{formatInr(walk.difference)}</td></tr>
      </tbody>
    </table>
  );
}

function WorkGroup({ title, note, exceptions, link }: { title: string; note: string; exceptions: ReviewedException[]; link: (type: ExceptionType) => string }) {
  const types = [...new Set(exceptions.map((e) => e.type))]
    .map((type) => ({ type, items: exceptions.filter((e) => e.type === type) }))
    .sort((a, b) => total(b.items) - total(a.items));
  return (
    <div className="work-group">
      <header><span>{title}</span><span className="num">{formatInr(total(exceptions))}</span></header>
      <p className="small muted">{note}</p>
      <ul>
        {types.map(({ type, items }) => (
          <li key={type}>
            <Link className="work-row" href={link(type)}>
              <strong className="num">{items.length}</strong><span>{RULES[type].title}</span><span className="num">{formatInr(total(items))}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
