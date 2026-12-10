import { z } from "zod";
import type { ReconEnvironment } from "./paths.js";

export const DEFAULT_RECON_TIME_ZONE = "Asia/Kolkata";

const ReconNowSchema = z.iso.datetime({ offset: true });
const ReconTimeZoneSchema = z.string().min(1);

export interface ReconClock {
  now: Date;
  timeZone: string;
  simulated: boolean;
}

export function readReconClock(environment: ReconEnvironment = process.env): ReconClock {
  const rawNow = environment.RECON_NOW;
  const now = rawNow === undefined ? new Date() : parseReconNow(rawNow);
  const rawTimeZone = environment.RECON_TZ;
  const timeZone = rawTimeZone === undefined
    ? DEFAULT_RECON_TIME_ZONE
    : parseReconTimeZone(rawTimeZone);

  validateTimeZone(timeZone);
  return { now, timeZone, simulated: rawNow !== undefined };
}

export function parseReconNow(value: string): Date {
  const result = ReconNowSchema.safeParse(value);
  if (!result.success) {
    throw new Error("RECON_NOW must be an ISO timestamp with an explicit UTC offset.");
  }

  const now = new Date(result.data);
  if (!Number.isFinite(now.getTime())) {
    throw new Error("RECON_NOW must be a valid timestamp.");
  }
  return now;
}

export function parseReconTimeZone(value: string): string {
  const result = ReconTimeZoneSchema.safeParse(value);
  if (!result.success) throw new Error("RECON_TZ must be a valid IANA timezone.");
  validateTimeZone(result.data);
  return result.data;
}

export function validateTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date(0));
  } catch {
    throw new Error(`RECON_TZ is not a valid IANA timezone: ${timeZone}`);
  }
}
