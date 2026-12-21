"use client";

import { useState } from "react";
import type { Day } from "@/domain/daily";
import { formatInr } from "@/domain/money";
import { formatDate } from "@/domain/time";

const MARKS = [1, 0.5, 0];

/** The next round number of rupees at or above the tallest day, so the axis reads cleanly. */
function axisTop(max: number): number {
  const power = 10 ** Math.floor(Math.log10(max));
  return ([1, 2, 3, 4, 5, 6, 8, 10].find((n) => n * power >= max) ?? 10) * power;
}

const shortInr = (paise: number) => (paise >= 1_00_000_00 ? `₹${paise / 1_00_000_00}L` : `₹${paise / 1_000_00}K`);

export function DaysChart({ days }: { days: Day[] }) {
  const [active, setActive] = useState<Day | null>(null);
  // Days when a gateway took money back can go below what the couriers sent, so the pair is drawn as one total.
  const total = (d: Day) => Math.max(0, d.gateway + d.cod);
  const top = axisTop(Math.max(1_000_00, ...days.map((d) => total(d) + d.missing)));
  const percent = (paise: number) => `${(Math.max(0, paise) / top) * 100}%`;
  const missing = days.find((d) => d.missing > 0);
  const shown = active ?? missing;

  return (
    <figure>
      <figcaption className="card-head">
        <h2>Money into the bank, day by day</h2>
        <span className="keys" style={{ margin: 0 }}>
          <span className="key small"><i className="fill-received" /> Gateways</span>
          <span className="key small"><i className="fill-cod" /> Couriers</span>
          {missing && <span className="key small"><i className="gone" /> Sent, never arrived</span>}
        </span>
      </figcaption>
      <div className="days" onMouseLeave={() => setActive(null)}>
        <div className="days-axis num" aria-hidden="true">
          {MARKS.map((f) => <span key={f} style={{ bottom: `${f * 100}%` }}>{f ? shortInr(top * f) : "0"}</span>)}
        </div>
        <div className="days-plot">
          {MARKS.map((f) => <div key={f} className="gridline" style={{ bottom: `${f * 100}%` }} />)}
          {days.map((d) => (
            <button
              key={d.date} type="button" className="day" onMouseEnter={() => setActive(d)} onFocus={() => setActive(d)} onBlur={() => setActive(null)}
              aria-label={`${formatDate(d.date)}: ${formatInr(d.gateway)} from gateways, ${formatInr(d.cod)} from couriers${d.missing ? `, ${formatInr(d.missing)} missing` : ""}`}
            >
              {d.missing > 0 && <span className="gone" style={{ height: percent(d.missing) }} />}
              <span className="fill-cod" style={{ height: percent(Math.min(d.cod, total(d))) }} />
              <span className="fill-received" style={{ height: percent(d.gateway) }} />
            </button>
          ))}
        </div>
        <div className="days-labels num" aria-hidden="true">
          {[0, 0.25, 0.5, 0.75, 1].map((f) => <span key={f}>{formatDate(days[Math.round(f * (days.length - 1))]!.date).slice(0, -5)}</span>)}
        </div>
      </div>
      <p className="days-readout small muted num">
        {shown && (
          <>
            {formatDate(shown.date)}: {formatInr(shown.gateway)} from gateways, {formatInr(shown.cod)} from couriers
            {shown.missing > 0 && <span className="tone-missing">, and {formatInr(shown.missing)} that never arrived</span>}
          </>
        )}
      </p>
    </figure>
  );
}
