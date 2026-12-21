"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { formatDate } from "@/domain/time";

interface Upload { name: string; state: "waiting" | "done" | "failed"; message: string }
interface Imported { label: string; rows: number; rejected: { line: number; reason: string }[]; firstDay: string | null; lastDay: string | null }

const describe = (r: Imported) =>
  `${r.label}: ${r.rows.toLocaleString("en-IN")} rows${r.firstDay && r.lastDay ? `, ${formatDate(r.firstDay)} to ${formatDate(r.lastDay)}` : ""}${r.rejected.length ? `. ${r.rejected.length} rows could not be read, starting at line ${r.rejected[0]!.line} (${r.rejected[0]!.reason})` : ""}`;

const MAX_BYTES = 4 * 1024 * 1024;

async function send(file: File): Promise<Upload> {
  // The host refuses larger requests before our code sees them, so say it here.
  if (file.size > MAX_BYTES) return { name: file.name, state: "failed", message: "This file is over 4 MB. Split it by date and add the parts." };
  const body = new FormData();
  body.set("file", file);
  try {
    const response = await fetch("/api/imports", { method: "POST", body });
    const result = await response.json();
    return response.ok ? { name: file.name, state: "done", message: describe(result) } : { name: file.name, state: "failed", message: result.error };
  } catch {
    return { name: file.name, state: "failed", message: "The upload did not go through. Check your connection and add it again." };
  }
}

export function Uploader() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const busy = uploads.some((u) => u.state === "waiting");

  async function add(files: File[]) {
    if (!files.length || busy) return;
    setUploads(files.map((f) => ({ name: f.name, state: "waiting", message: "Reading" })));
    for (const [i, file] of files.entries()) {
      const outcome = await send(file);
      setUploads((all) => all.map((u, n) => (n === i ? outcome : u)));
    }
    router.refresh();
  }

  return (
    <div>
      <div
        className={`drop ${over ? "over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void add([...e.dataTransfer.files]); }}
      >
        <p>Drop CSV files here</p>
        <button type="button" className="button primary" disabled={busy} onClick={() => input.current?.click()}>{busy ? "Adding files" : "Choose files"}</button>
        <p className="small muted">CSV, up to 4 MB each. We recognise each report by its columns.</p>
        <input ref={input} type="file" accept=".csv,text/csv" multiple hidden onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = ""; }} />
      </div>
      {uploads.length > 0 && (
        <ul className="upload-list" aria-live="polite">
          {uploads.map((u, i) => (
            <li key={i}><span>{u.name}</span><span className={`tag ${u.state === "done" ? "good" : u.state === "failed" ? "problem" : "waiting"}`}>{u.state === "done" ? "Added" : u.state === "failed" ? "Not added" : "Waiting"}</span><span className="small muted">{u.message}</span></li>
          ))}
        </ul>
      )}
    </div>
  );
}
