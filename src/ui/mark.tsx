/** Two lines, what we were owed and what arrived, meeting at one point. */
export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="7" fill="#14201a" />
      <path d="M7 11h10l8 5-8 5H7" fill="none" stroke="#fff" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx="7" cy="16" r="2" fill="#86b79d" />
    </svg>
  );
}
