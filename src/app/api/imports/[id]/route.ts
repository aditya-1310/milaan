import { removeImport } from "@/server/imports";
import { authorised } from "@/server/session";

export const DELETE = authorised<{ params: Promise<{ id: string }> }>(async (_, { params }) => {
  const { id } = await params;
  if (!/^\d{1,15}$/.test(id) || !(await removeImport(Number(id)))) return Response.json({ error: "That upload is already gone" }, { status: 404 });
  return Response.json({ ok: true });
});
