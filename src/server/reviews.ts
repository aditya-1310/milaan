import "server-only";
import { query } from "./db";

export type ReviewStatus = "open" | "working" | "resolved";

export interface Review {
  status: ReviewStatus;
  note: string;
  reviewedAt: Date;
  history: { status: ReviewStatus; note: string; reviewedAt: Date }[];
}

/** Reviews are only ever added, so the history of a decision cannot be rewritten. */
export async function reviewException(key: string, { status, note }: { status: ReviewStatus; note: string }): Promise<void> {
  await query(`insert into exception_reviews (exception_key, status, note) values ($1, $2, $3)`, [key, status, note]);
}

export async function reviewsFor(period: string): Promise<Map<string, Review>> {
  const rows = await query<{ key: string; status: ReviewStatus; note: string; reviewedAt: Date }>(
    `select exception_key as key, status, note, reviewed_at as "reviewedAt" from exception_reviews
     where starts_with(exception_key, $1) order by id`,
    [`${period}:`],
  );
  const reviews = new Map<string, Review>();
  for (const { key, ...entry } of rows) reviews.set(key, { ...entry, history: [...(reviews.get(key)?.history ?? []), entry] });
  return reviews;
}
