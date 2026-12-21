import { z } from "zod";
import { checkPassword } from "@/server/auth";
import { endSession, startSession } from "@/server/session";

const body = z.object({ password: z.string().max(200) });

export async function POST(request: Request) {
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Enter the password" }, { status: 400 });
  const address = request.headers.get("x-real-ip") ?? "local";
  const outcome = await checkPassword(parsed.data.password, address);
  if (outcome === "locked") return Response.json({ error: "Too many wrong tries. Wait 15 minutes, then try again." }, { status: 429 });
  if (outcome === "wrong") return Response.json({ error: "That password is not right." }, { status: 401 });
  await startSession();
  return Response.json({ ok: true });
}

export async function DELETE() {
  await endSession();
  return Response.json({ ok: true });
}
