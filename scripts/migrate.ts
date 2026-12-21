import { migrate } from "@/server/migrate";

// A preview build must not change the production schema before its code is live.
if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== "production") {
  console.log("Not a production build, leaving the database alone");
  process.exit(0);
}

const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL first.");
  process.exit(1);
}
const applied = await migrate(url);
console.log(applied.length ? `Applied ${applied.join(", ")}` : "Database is up to date");
