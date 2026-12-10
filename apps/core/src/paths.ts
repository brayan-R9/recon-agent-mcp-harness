import { homedir } from "node:os";
import { resolve } from "node:path";

export type ReconEnvironment = Readonly<Record<string, string | undefined>>;

export function getReconHome(environment: ReconEnvironment = process.env): string {
  const configuredHome = environment.RECON_HOME;
  if (configuredHome === undefined) return resolve(homedir(), ".recon");
  if (configuredHome.trim().length === 0) {
    throw new Error("RECON_HOME must be a non-empty path when set.");
  }
  return resolve(configuredHome);
}
