"use client";

export default function ErrorScreen({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="card empty">
      <strong>We could not load this month</strong>
      <p>Your files are safe. This is usually the database waking up.</p>
      <p style={{ marginTop: 16 }}><button type="button" className="button" onClick={reset}>Try again</button></p>
    </div>
  );
}
