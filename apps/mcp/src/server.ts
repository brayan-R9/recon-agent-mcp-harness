import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { McpServer, type SdkLogger } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import {
  CheckRequestSchema,
  CheckResponseSchema,
  ErrorResponseSchema,
  ReplyRequestSchema,
  ReplyResponseSchema
} from "@recon/shared";

const CORE_TIMEOUT_MS = 40_000;
const DEFAULT_CORE_URL = "http://127.0.0.1:4317";

type CoreFetch = typeof fetch;
type ResponseBoundary<T> = {
  safeParse(value: unknown): { success: true; data: T } | { success: false; error: unknown };
};

export function createReconMcpServer(
  fetchCore: CoreFetch = fetch,
  coreUrl = process.env.RECON_CORE_URL ?? DEFAULT_CORE_URL
): McpServer {
  const server = new McpServer(
    { name: "recon", version: "0.1.0" },
    {
      instructions: [
        "Call recon_check before advising on or doing any release, deploy, or merge to main.",
        "Recon returns policy advice; it does not create approvals. The Bash hook separately gates commands.",
        "When a hook provides a coaching case id, do not call recon_check again; send the user's answer to recon_reply with that case id."
      ].join(" "),
      logger: stderrLogger
    }
  );

  server.registerTool(
    "recon_check",
    {
      title: "Check a release with Recon",
      description: "Check release, deploy, or merge intent against Recon policy before advising or acting.",
      inputSchema: CheckRequestSchema.pick({ message: true, commit: true })
    },
    async ({ message, commit }) => {
      const body = CheckRequestSchema.parse({
        message,
        source: "mcp",
        ...(commit === undefined ? {} : { commit })
      });
      return callCore(fetchCore, coreUrl, "/check", body, CheckResponseSchema);
    }
  );

  server.registerTool(
    "recon_reply",
    {
      title: "Reply to Recon coaching",
      description: "Send the user's answer to an open Recon coaching case using its case id.",
      inputSchema: ReplyRequestSchema
    },
    async (request) => {
      const body = ReplyRequestSchema.parse(request);
      return callCore(fetchCore, coreUrl, "/reply", body, ReplyResponseSchema);
    }
  );

  return server;
}

async function callCore<T>(
  fetchCore: CoreFetch,
  coreUrl: string,
  route: "/check" | "/reply",
  body: unknown,
  responseSchema: ResponseBoundary<T>
) {
  try {
    const base = new URL(coreUrl);
    const response = await fetchCore(new URL(route, ensureTrailingSlash(base)).href, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(CORE_TIMEOUT_MS)
    });
    const raw: unknown = await response.json();
    if (!response.ok) {
      const error = ErrorResponseSchema.safeParse(raw);
      return errorResult(error.success ? error.data.error : "The core returned an invalid error response.");
    }
    const result = responseSchema.safeParse(raw);
    if (!result.success) return errorResult("The core returned an invalid response.");
    return {
      content: [{ type: "text" as const, text: JSON.stringify(result.data) }]
    };
  } catch {
    return errorResult("The core is unavailable or timed out; no approval can be assumed.");
  }
}

function ensureTrailingSlash(url: URL): URL {
  const copy = new URL(url.href);
  if (!copy.pathname.endsWith("/")) copy.pathname += "/";
  return copy;
}

function errorResult(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: `Recon core error: ${message} No approval can be assumed.` }]
  };
}

const stderrLogger: SdkLogger = {
  debug: () => undefined,
  warn: () => { process.stderr.write("[recon-mcp] SDK warning\n"); }
};

function main(): void {
  serveStdio(() => createReconMcpServer(), {
    onerror: () => process.stderr.write("[recon-mcp] MCP transport error\n")
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch {
    process.stderr.write("[recon-mcp] Server failed to start\n");
    process.exitCode = 1;
  }
}
