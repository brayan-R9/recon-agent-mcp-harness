import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSignoffs } from "./signoffs.js";

let reconHome: string;
let originalReconHome: string | undefined;

beforeEach(async () => {
  originalReconHome = process.env.RECON_HOME;
  reconHome = await mkdtemp(join(tmpdir(), "recon-signoffs-test-"));
  process.env.RECON_HOME = reconHome;
});

afterEach(async () => {
  if (originalReconHome === undefined) delete process.env.RECON_HOME;
  else process.env.RECON_HOME = originalReconHome;
  await rm(reconHome, { recursive: true, force: true });
});

describe("sign-off reader", () => {
  it("returns no records when the temporary sign-off file does not exist", async () => {
    expect(await readSignoffs()).toEqual([]);
  });

  it("reads and validates records from the configured temporary RECON_HOME", async () => {
    const records = [{ commit: "a".repeat(40), approvedBy: "priya", expiresAt: "2026-12-11T16:00:00+05:30" }];
    await mkdir(reconHome, { recursive: true });
    await writeFile(join(reconHome, "signoffs.json"), JSON.stringify(records));
    expect(await readSignoffs()).toEqual(records);
  });

  it("rejects malformed JSON", async () => {
    await writeFile(join(reconHome, "signoffs.json"), "not json");
    await expect(readSignoffs()).rejects.toThrow();
  });

  it("rejects records that do not satisfy the sign-off schema", async () => {
    await writeFile(join(reconHome, "signoffs.json"), JSON.stringify([{ commit: "short", approvedBy: "", expiresAt: "tomorrow" }]));
    await expect(readSignoffs()).rejects.toThrow();
  });

  it.each(["", "  "])("rejects a record with approvedBy %j", async (approvedBy) => {
    const record = {
      commit: "a".repeat(40),
      approvedBy,
      expiresAt: "2026-12-12T16:00:00+05:30"
    };
    await writeFile(join(reconHome, "signoffs.json"), JSON.stringify([record]));
    await expect(readSignoffs()).rejects.toThrow();
  });
});
