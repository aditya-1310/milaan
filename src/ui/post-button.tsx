"use client";

import { useState } from "react";

/** A one-shot action that reports its own outcome in place. */
export function PostButton({ url, label, done }: { url: string; label: string; done: string }) {
  const [state, setState] = useState<"idle" | "busy" | "done" | "failed">("idle");
  async function run() {
    setState("busy");
    const response = await fetch(url, { method: "POST" }).catch(() => null);
    setState(response?.ok ? "done" : "failed");
  }
  const text = { idle: label, busy: "Sending", done, failed: "Not sent, try again" }[state];
  return <button type="button" className="button" onClick={run} disabled={state === "busy" || state === "done"} aria-live="polite">{text}</button>;
}
