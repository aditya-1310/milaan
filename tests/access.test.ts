import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queueAlert, recentAlerts, sendDueAlerts } from "@/server/alerts";
import { checkPassword } from "@/server/auth";
import { query } from "@/server/db";
import { issueSession, isValidSession } from "@/server/session";
import { resetDatabase } from "./support/reset";

beforeEach(resetDatabase);
afterEach(() => vi.unstubAllEnvs());

describe("signing in", () => {
  beforeEach(() => {
    vi.stubEnv("SESSION_SECRET", "s".repeat(32));
    vi.stubEnv("APP_PASSWORD", "correct horse");
  });

  it("accepts the right password and only that", async () => {
    expect(await checkPassword("correct horse", "1.1.1.1")).toBe("ok");
    expect(await checkPassword("Correct horse", "1.1.1.1")).toBe("wrong");
    expect(await checkPassword("", "1.1.1.1")).toBe("wrong");
  });

  it("locks an address out after ten wrong tries, even with the right password, but not others", async () => {
    for (let i = 0; i < 10; i++) expect(await checkPassword("guess", "1.1.1.1")).toBe("wrong");
    expect(await checkPassword("correct horse", "1.1.1.1")).toBe("locked");
    expect(await checkPassword("correct horse", "2.2.2.2")).toBe("ok");
    await query(`update login_failures set failed_at = now() - interval '16 minutes'`);
    expect(await checkPassword("correct horse", "1.1.1.1")).toBe("ok");
  });

  it("never lets anyone in when no password is configured", async () => {
    vi.stubEnv("APP_PASSWORD", "");
    expect(await checkPassword("", "1.1.1.1")).toBe("wrong");
  });

  it("rejects expired, altered and foreign sessions", async () => {
    const now = Date.now();
    const token = await issueSession(now);
    expect(await isValidSession(token, now)).toBe(true);
    expect(await isValidSession(token, now + 13 * 3_600_000)).toBe(false);
    const [expiry, signature] = token.split(".") as [string, string];
    expect(await isValidSession(`${Number(expiry) + 1}.${signature}`, now)).toBe(false);
    expect(await isValidSession(undefined, now)).toBe(false);
    vi.stubEnv("SESSION_SECRET", "t".repeat(32));
    expect(await isValidSession(token, now)).toBe(false);
  });
});

describe("alerts", () => {
  async function fakeNtfy(answers: number[]) {
    const seen: { topic: string; title: string }[] = [];
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      seen.push(JSON.parse(body));
      res.writeHead(answers.shift() ?? 200).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    vi.stubEnv("NTFY_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    vi.stubEnv("NTFY_TOPIC", "topic");
    return { seen, close: () => server.close() };
  }

  it("sends each alert once, however often it is raised or the queue is drained", async () => {
    const ntfy = await fakeNtfy([]);
    await queueAlert("a", "Refund failed", "Order PG1");
    await queueAlert("a", "Refund failed", "Order PG1");
    await Promise.all([sendDueAlerts(), sendDueAlerts()]);
    await sendDueAlerts();
    ntfy.close();
    expect(ntfy.seen).toEqual([expect.objectContaining({ topic: "topic", title: "Refund failed" })]);
  });

  it("keeps an alert that failed and sends it when it is next due", async () => {
    const ntfy = await fakeNtfy([503]);
    await queueAlert("a", "Refund failed", "Order PG1");
    expect(await sendDueAlerts()).toEqual({ sent: 0, failed: 1 });
    expect(await sendDueAlerts()).toEqual({ sent: 0, failed: 0 });
    await query(`update alerts set next_attempt_at = now()`);
    expect(await sendDueAlerts()).toEqual({ sent: 1, failed: 0 });
    ntfy.close();
    expect(await recentAlerts()).toMatchObject([{ attempts: 2, last_error: null }]);
  });
});
