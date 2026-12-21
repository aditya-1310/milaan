"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function RemoveUpload({ id, name }: { id: number; name: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function remove() {
    if (!window.confirm(`Take back everything ${name} added? You can upload it again later.`)) return;
    setBusy(true);
    const response = await fetch(`/api/imports/${id}`, { method: "DELETE" }).catch(() => null);
    if (!response?.ok) window.alert("It could not be removed. Try again.");
    setBusy(false);
    router.refresh();
  }
  return <button type="button" className="button plain" disabled={busy} onClick={remove} aria-label={`Remove ${name}`}>{busy ? "Removing" : "Remove"}</button>;
}
