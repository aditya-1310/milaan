import { runDaily } from "@/server/summary";

export const maxDuration = 60;

/** Called by Vercel Cron, which sends CRON_SECRET as a bearer token. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return Response.json({ error: "Not allowed" }, { status: 401 });
  return Response.json(await runDaily());
}
