import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CommitShaSchema,
  SignoffFileSchema,
  SignoffRecordSchema,
  type SignoffRecord
} from "@recon/shared";
import { readReconClock } from "../apps/core/src/clock.js";
import { getReconHome, type ReconEnvironment } from "../apps/core/src/paths.js";

interface SignoffArguments {
  commit: string;
  approvedBy: string;
  hours: number;
}

export async function main(
  args: readonly string[] = process.argv.slice(2),
  environment: ReconEnvironment = process.env
): Promise<SignoffRecord> {
  const input = parseArguments(args);
  const clock = readReconClock(environment);
  const expiresAt = new Date(clock.now().getTime() + input.hours * 60 * 60 * 1000).toISOString();
  const newRecord = SignoffRecordSchema.parse({
    commit: input.commit,
    approvedBy: input.approvedBy,
    expiresAt
  });

  const reconHome = getReconHome(environment);
  await mkdir(reconHome, { recursive: true, mode: 0o700 });
  const records = await readExistingRecords(join(reconHome, "signoffs.json"));
  const updatedRecords = SignoffFileSchema.parse([...records, newRecord]);
  const destination = join(reconHome, "signoffs.json");
  const temporaryPath = `${destination}.${process.pid}.${randomUUID()}.tmp`;

  try {
    await writeFile(temporaryPath, `${JSON.stringify(updatedRecords, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600
    });
    await rename(temporaryPath, destination);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }

  console.log(`Recorded sign-off for ${newRecord.commit}; expires ${newRecord.expiresAt}.`);
  return newRecord;
}

function parseArguments(args: readonly string[]): SignoffArguments {
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (!flag?.startsWith("--") || value === undefined || value.startsWith("--")) {
      throw new Error("Usage: npm run signoff -- --commit <sha> --by <name> --hours <n>");
    }
    if (!["--commit", "--by", "--hours"].includes(flag) || values.has(flag)) {
      throw new Error(`Unknown or repeated sign-off option: ${flag}`);
    }
    values.set(flag, value);
  }

  const commit = values.get("--commit");
  const approvedBy = values.get("--by")?.trim();
  const hoursValue = values.get("--hours");
  if (!commit || !CommitShaSchema.safeParse(commit).success) {
    throw new Error("--commit must be a full 40-character hexadecimal SHA.");
  }
  if (!approvedBy) throw new Error("--by must name the approving person.");
  const hours = Number(hoursValue);
  if (hoursValue === undefined || !Number.isFinite(hours) || hours <= 0) {
    throw new Error("--hours must be a positive finite number.");
  }
  return { commit, approvedBy, hours };
}

async function readExistingRecords(path: string): Promise<SignoffRecord[]> {
  let contents: string;
  try {
    contents = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(contents) as unknown;
  } catch (error) {
    throw new Error(`Could not parse existing signoffs.json; refusing to write: ${errorMessage(error)}`);
  }

  const result = SignoffFileSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(`Existing signoffs.json is invalid; refusing to write: ${result.error.message}`);
  }
  return result.data;
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().catch((error: unknown) => {
    console.error(`[recon] ${errorMessage(error)}`);
    process.exitCode = 1;
  });
}
