"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Mark } from "./mark";

export function SignIn() {
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const password = new FormData(event.currentTarget).get("password");
    try {
      const response = await fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) });
      if (response.ok) {
        router.replace("/");
        router.refresh();
        return;
      }
      setError((await response.json()).error);
    } catch {
      setError("We could not reach the server. Check your connection.");
    }
    setBusy(false);
  }

  return (
    <form onSubmit={submit}>
      <Mark size={36} />
      <h1>Milaan: did every rupee reach the bank?</h1>
      <label>
        Team password
        <input className="field" name="password" type="password" autoComplete="current-password" autoFocus required />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="button primary" disabled={busy}>{busy ? "Signing in" : "Sign in"}</button>
    </form>
  );
}
