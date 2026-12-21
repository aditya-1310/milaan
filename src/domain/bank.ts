import type { BankLine, Facts } from "./facts";

const squash = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, "");
/** Shorter references could turn up inside an unrelated narration by chance. */
const MIN_LENGTH = 6;

/** Whether the reference stands on its own in the text, however it is punctuated, and not inside a longer one. */
const standsAlone = (squashed: string, text: string) =>
  new RegExp(`(?<![A-Z0-9])${[...squashed].join("[^A-Z0-9]*")}(?![A-Z0-9])`).test(text.toUpperCase());

/**
 * Finds the payout or remittance reference in each bank narration. Banks write the same transfer as
 * `NEFT/UTR123/…`, `neft-utr123-…` or with their own reference first, so we look for the references
 * our reports mention instead of trusting a position.
 */
export function matchBankRefs({ bank, settlements, remittances }: Facts): BankLine[] {
  const known = new Map([...settlements.map((s) => s.utr), ...remittances.map((r) => r.ref)].map((ref) => [squash(ref), ref]));
  known.delete("");
  const candidates = [...known.keys()].filter((ref) => ref.length >= MIN_LENGTH).sort((a, b) => b.length - a.length);
  return bank.map((line) => {
    const narration = squash(line.narration);
    const ref = known.get(squash(line.ref)) ?? known.get(candidates.find((candidate) => narration.includes(candidate) && standsAlone(candidate, line.narration)) ?? "");
    return ref === undefined || ref === line.ref ? line : { ...line, ref };
  });
}
