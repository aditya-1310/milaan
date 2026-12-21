import "server-only";
import { createHash } from "node:crypto";
import type { Facts } from "@/domain/facts";
import { parseSource, SOURCES, type SourceName } from "@/domain/sources";
import { istDate } from "@/domain/time";
import { query, transaction } from "./db";
import { TABLES, upsertSql } from "./tables";

const MAX_REMEMBERED_REJECTIONS = 200;

type Row = Facts[keyof Facts][number];

function dayOf(row: Row): string {
  if ("placedAt" in row) return istDate(row.placedAt);
  if ("at" in row) return istDate(row.at);
  if ("settledOn" in row) return row.settledOn;
  if ("remittedOn" in row) return row.remittedOn;
  return "openedOn" in row ? row.openedOn : row.date;
}

export interface Import {
  id: number;
  source: SourceName;
  label: string;
  filename: string;
  rows: number;
  rejected: { line: number; reason: string }[];
  firstDay: string | null;
  lastDay: string | null;
}

export async function importFile(filename: string, text: string): Promise<Import> {
  const { source, table, rows, rejected } = parseSource(text);
  let firstDay: string | null = null;
  let lastDay: string | null = null;
  for (const row of rows) {
    const day = dayOf(row);
    if (firstDay === null || day < firstDay) firstDay = day;
    if (lastDay === null || day > lastDay) lastDay = day;
  }

  const sha256 = createHash("sha256").update(text).digest("hex");
  const facts = JSON.stringify(rows);
  const id = await transaction(async (client) => {
    const { rows: [created] } = await client.query<{ id: number }>(
      `insert into imports (source, filename, sha256, rows, rejected, first_day, last_day, facts) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [source, filename, sha256, rows.length, JSON.stringify(rejected.slice(0, MAX_REMEMBERED_REJECTIONS)), firstDay, lastDay, facts],
    );
    await client.query(upsertSql(TABLES[table]), [facts, created!.id]);
    // The same file again now owns every row the first copy wrote, so the first copy has nothing left to say.
    await client.query(`delete from imports where sha256 = $1 and id <> $2`, [sha256, created!.id]);
    return created!.id;
  });
  await query(`select nextval('ledger_version')`);
  return { id, source, label: SOURCES[source].label, filename, rows: rows.length, rejected, firstDay, lastDay };
}

export async function listImports(): Promise<(Import & { importedAt: Date })[]> {
  const rows = await query<Omit<Import, "label"> & { importedAt: Date }>(
    `select id, source, filename, rows, rejected, first_day as "firstDay", last_day as "lastDay", imported_at as "importedAt" from imports order by id desc`,
  );
  return rows.map((r) => ({ ...r, label: SOURCES[r.source].label }));
}

/**
 * Takes back everything the upload wrote, then replays the other uploads of that report so rows they
 * share come back as they were. Payments and refunds that webhooks also reported stay.
 */
export async function removeImport(id: number): Promise<boolean> {
  const removed = await transaction(async (client) => {
    await client.query(`update payments set import_id = null, fee = null, tax = null, method = '' where import_id = $1 and in_webhook`, [id]);
    await client.query(`update refunds set import_id = null where import_id = $1 and in_webhook`, [id]);
    for (const table of Object.values(TABLES)) await client.query(`delete from ${table.name} where import_id = $1`, [id]);
    const { rows: [gone] } = await client.query<{ source: SourceName }>(`delete from imports where id = $1 returning source`, [id]);
    if (!gone) return false;
    const { rows: others } = await client.query<{ id: number; facts: string }>(`select id, facts::text from imports where source = $1 order by id`, [gone.source]);
    for (const other of others) await client.query(upsertSql(TABLES[SOURCES[gone.source].table]), [other.facts, other.id]);
    return true;
  });
  await query(`select nextval('ledger_version')`);
  return removed;
}

/** Forgets every webhook, and anything only a webhook told us. Used to start a replay from nothing. */
export async function clearWebhooks(): Promise<void> {
  await transaction(async (client) => {
    await client.query(`delete from payments where import_id is null`);
    await client.query(`delete from refunds where import_id is null`);
    await client.query(`update payments set in_webhook = false where in_webhook`);
    await client.query(`update refunds set in_webhook = false where in_webhook`);
    await client.query(`truncate webhook_events, webhook_rejections restart identity`);
  });
  await query(`select nextval('ledger_version')`);
}
