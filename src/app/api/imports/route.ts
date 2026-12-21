import { importFile, listImports } from "@/server/imports";
import { authorised } from "@/server/session";

export const maxDuration = 60;
const MAX_BYTES = 4 * 1024 * 1024;

export const GET = authorised(async () => Response.json({ imports: await listImports() }));

/** One file per request, so one bad file never blocks the others. */
export const POST = authorised(async (request) => {
  const file = (await request.formData().catch(() => null))?.get("file");
  if (!(file instanceof File)) return Response.json({ error: "Attach one CSV as `file`" }, { status: 400 });
  if (file.size > MAX_BYTES) return Response.json({ error: "This file is over 4 MB. Split it by date and upload the parts." }, { status: 413 });
  const text = new TextDecoder("utf-8").decode(await file.arrayBuffer());
  try {
    return Response.json(await importFile(file.name.slice(0, 200), text), { status: 201 });
  } catch (error) {
    // Problems with the file are ours to explain. Problems with the database are not the user's fault.
    if (error instanceof Error && !("severity" in error) && !("syscall" in error)) return Response.json({ error: error.message }, { status: 422 });
    throw error;
  }
});
