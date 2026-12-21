import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { loadDirectory } from "@/domain/load";
import { reconcile } from "@/domain/reconcile";

const DATA = "data/2026-11";
const files = readdirSync(DATA).filter((f) => f.endsWith(".csv"));
let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "milaan-load-"));
  for (const file of files) copyFileSync(join(DATA, file), join(folder, file));
});
afterEach(() => rmSync(folder, { recursive: true }));

it.each(files)("gives the same answer when %s is in the folder twice", (file) => {
  copyFileSync(join(DATA, file), join(folder, `copy of ${file}`));
  const once = reconcile(loadDirectory(DATA).facts, { period: "2026-11" });
  const twice = reconcile(loadDirectory(folder).facts, { period: "2026-11" });
  expect({ walk: twice.walk, exceptions: twice.exceptions }).toEqual({ walk: once.walk, exceptions: once.exceptions });
});
