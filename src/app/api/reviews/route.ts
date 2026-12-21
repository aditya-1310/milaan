import { z } from "zod";
import { reviewException } from "@/server/reviews";
import { authorised } from "@/server/session";

const body = z.object({
  key: z.string().regex(/^\d{4}-\d\d:[A-Z_]+:[^:]*:[^:]*$/).max(400),
  status: z.enum(["open", "working", "resolved"]),
  note: z.string().trim().max(1000),
});

export const POST = authorised(async (request) => {
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "That review is not valid" }, { status: 400 });
  const { key, ...review } = parsed.data;
  await reviewException(key, review);
  return Response.json({ ok: true }, { status: 201 });
});
