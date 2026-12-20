import {
  CasesResponseSchema,
  HealthResponseSchema,
  type CaseView,
  type HealthResponse
} from "@recon/shared/schemas";

export class CoreUnreachableError extends Error {
  constructor(message = "Recon core is unavailable.") {
    super(message);
    this.name = "CoreUnreachableError";
  }
}

async function getJson(path: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(path, { cache: "no-store" });
  } catch {
    throw new CoreUnreachableError();
  }

  const contentType = response.headers.get("content-type") ?? "";
  const body = await response.text();
  let payload: unknown;
  try {
    payload = JSON.parse(body) as unknown;
  } catch {
    throw new CoreUnreachableError();
  }

  if (!response.ok) {
    throw new CoreUnreachableError(errorMessage(payload) ?? "Recon core returned an error.");
  }
  if (!contentType.toLowerCase().includes("json")) {
    throw new CoreUnreachableError();
  }
  return payload;
}

function errorMessage(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null || !("error" in payload)) return null;
  const message = payload.error;
  return typeof message === "string" && message.trim().length > 0 ? message : null;
}

export async function fetchCases(): Promise<CaseView[]> {
  return CasesResponseSchema.parse(await getJson("/api/recon/cases"));
}

export async function fetchHealth(): Promise<HealthResponse> {
  return HealthResponseSchema.parse(await getJson("/api/recon/health"));
}
