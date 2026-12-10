import { appendFile, mkdir } from "node:fs/promises";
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

export async function appendTrace(record: unknown, reconHome = getReconHome()): Promise<TraceRecord> {
  const validated = TraceRecordSchema.parse(record);
  const redacted = TraceRecordSchema.parse(redactValue(validated)) as TraceRecord;
  await mkdir(reconHome, { recursive: true, mode: 0o700 });
  await appendFile(join(reconHome, "traces.jsonl"), `${JSON.stringify(redacted)}\n`, {
    encoding: "utf8",
    mode: 0o600
  });
  return redacted;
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
