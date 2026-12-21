import { formatInr } from "@/domain/money";
import { formatDate } from "@/domain/time";
import type { Step } from "@/domain/trace";

const SPOKEN = { done: "", waiting: "Waiting: ", problem: "Problem: " };

export function Trail({ steps }: { steps: Step[] }) {
  return (
    <ol className="trail">
      {steps.map((s, i) => (
        <li key={i} className={s.state}>
          {s.on ? <time className="muted num" dateTime={s.on}>{formatDate(s.on)}</time> : <span className="no-date muted">Not yet</span>}
          <span className="dot" aria-hidden="true" />
          <span><span className="visually-hidden">{SPOKEN[s.state]}</span><span className="step">{s.title}</span><small>{s.detail}</small></span>
          <span className="num">{s.amount !== null && formatInr(s.amount)}</span>
        </li>
      ))}
    </ol>
  );
}
