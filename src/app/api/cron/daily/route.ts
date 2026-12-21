import { timingSafeEqual } from "node:crypto";
import { runDaily } from "@/server/summary";

export const maxDuration = 60;

/** Called by Vercel Cron, which sends CRON_SECRET as a bearer token. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (!secret || given.length !== expected.length || !timingSafeEqual(given, expected)) return Response.json({ error: "Not allowed" }, { status: 401 });
  return Response.json(await runDaily());
}
