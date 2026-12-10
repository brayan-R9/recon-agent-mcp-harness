import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { SignoffFileSchema, type SignoffRecord } from "@recon/shared";
import { getReconHome } from "./paths.js";

export async function readSignoffs(reconHome = getReconHome()): Promise<SignoffRecord[]> {
  let content: string;
  try {
    content = await readFile(join(reconHome, "signoffs.json"), "utf8");
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch (error) {
    throw new Error(`Could not parse signoffs.json: ${errorMessage(error)}`);
  }

  const result = SignoffFileSchema.safeParse(parsed);
  if (!result.success) throw new Error(`Invalid signoffs.json: ${result.error.message}`);
  return result.data;
}

export function hasValidSignoff(
  signoffs: readonly SignoffRecord[],
  commit: string | null,
  now: Date
): boolean {
  if (commit === null) return false;
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) throw new Error("Recon clock must be a valid date.");

  return signoffs.some((record) =>
    record.commit === commit && Date.parse(record.expiresAt) > nowMs
  );
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
