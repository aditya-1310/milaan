import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

const COOKIE = "milaan_session";
const HOURS = 12;

function sign(expiry: string): Buffer {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters");
  return createHmac("sha256", secret).update(expiry).digest();
}

export async function issueSession(now = Date.now()): Promise<string> {
  const expiry = String(now + HOURS * 3_600_000);
  return `${expiry}.${sign(expiry).toString("hex")}`;
}

export async function isValidSession(token: string | undefined, now = Date.now()): Promise<boolean> {
  const [, expiry, signature] = /^(\d+)\.([0-9a-f]{64})$/.exec(token ?? "") ?? [];
  if (!expiry || !signature || Number(expiry) <= now) return false;
  return timingSafeEqual(sign(expiry), Buffer.from(signature, "hex"));
}

export async function startSession(): Promise<void> {
  (await cookies()).set(COOKIE, await issueSession(), {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: HOURS * 3600,
  });
}

export async function endSession(): Promise<void> {
  (await cookies()).delete(COOKIE);
}

const isSignedIn = async () => isValidSession((await cookies()).get(COOKIE)?.value);

/** Every page calls this before reading data, so access never depends on a route list being complete. */
export async function requireSession(): Promise<void> {
  if (!(await isSignedIn())) redirect("/login");
}

type Handler<C> = (request: Request, context: C) => Promise<Response>;

/** The same check for API routes, plus one place where unexpected errors are logged and hidden. */
export function authorised<C>(handler: Handler<C>): Handler<C> {
  return async (request, context) => {
    if (!(await isSignedIn())) return Response.json({ error: "Sign in first" }, { status: 401 });
    try {
      return await handler(request, context);
    } catch (error) {
      console.error(new URL(request.url).pathname, error);
      return Response.json({ error: "Something went wrong on our side. Try again." }, { status: 500 });
    }
  };
}
