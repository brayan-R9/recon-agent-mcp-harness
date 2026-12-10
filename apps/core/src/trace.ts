import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { TraceRecordSchema, type TraceRecord } from "@recon/shared";
import { getReconHome } from "./paths.js";

const SECRET_PATTERNS = [
  /\b(?:sk|rk|pk)-[A-Za-z0-9_-]{12,}\b/gi,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(?:gh[pousr]_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{12,}\b/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi
];
const SECRET_ASSIGNMENT_PATTERN = /\b((?:[A-Z0-9]+[_-])*(?:API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?TOKEN|REFRESH[_-]?TOKEN|TOKEN|AUTHORIZATION|PASSWORD|SECRET))(\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;"']+)/gi;
const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi;
let pendingWrites: Promise<void> = Promise.resolve();

export async function appendTrace(record: unknown, reconHome = getReconHome()): Promise<TraceRecord> {
  return serializeWrite(async () => {
    const redacted = validateAndRedact(record);
    await mkdir(reconHome, { recursive: true, mode: 0o700 });
    await appendFile(join(reconHome, "traces.jsonl"), `${JSON.stringify(redacted)}\n`, {
      encoding: "utf8",
      mode: 0o600
    });
    return redacted;
  });
}

export async function readTraces(reconHome = getReconHome()): Promise<TraceRecord[]> {
  let content: string;
  try {
    content = await readFile(join(reconHome, "traces.jsonl"), "utf8");
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw error;
  }

  return content.split("\n")
    .filter((line) => line.length > 0)
    .map((line) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line) as unknown;
      } catch (error) {
        throw new Error(`Could not parse traces.jsonl: ${errorMessage(error)}`);
      }
      return TraceRecordSchema.parse(parsed);
    });
}

export async function replaceTrace(record: unknown, reconHome = getReconHome()): Promise<TraceRecord> {
  return serializeWrite(async () => {
    const redacted = validateAndRedact(record);
    const records = await readTraces(reconHome);
    const index = records.findIndex((candidate) => candidate.id === redacted.id);
    if (index < 0) throw new Error(`Case not found in traces.jsonl: ${redacted.id}`);
    records[index] = redacted;

    await mkdir(reconHome, { recursive: true, mode: 0o700 });
    const path = join(reconHome, "traces.jsonl");
    const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, `${records.map((entry) => JSON.stringify(entry)).join("\n")}\n`, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600
      });
      await rename(temporaryPath, path);
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw error;
    }
    return redacted;
  });
}

export function redactSecrets(value: string): string {
  let redacted = value.replace(PRIVATE_KEY_PATTERN, "[REDACTED PRIVATE KEY]");
  for (const pattern of SECRET_PATTERNS) {
    redacted = redacted.replace(pattern, (_match, prefix: string | undefined) =>
      prefix ? `${prefix}[REDACTED]` : "[REDACTED]"
    );
  }
  redacted = redacted.replace(SECRET_ASSIGNMENT_PATTERN, "$1$2[REDACTED]");
  return redacted;
}

function redactValue(value: unknown): unknown {
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return value.map(redactValue);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, redactValue(entry)]));
  }
  return value;
}

function validateAndRedact(record: unknown): TraceRecord {
  const validated = TraceRecordSchema.parse(record);
  return TraceRecordSchema.parse(redactValue(validated));
}

function serializeWrite<T>(operation: () => Promise<T>): Promise<T> {
  const result = pendingWrites.then(operation, operation);
  pendingWrites = result.then(() => undefined, () => undefined);
  return result;
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
