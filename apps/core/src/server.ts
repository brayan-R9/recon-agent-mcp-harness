import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { ErrorResponseSchema } from "@recon/shared";
import { createCoreApp } from "./app.js";
import type { ReconEnvironment } from "./paths.js";
import { redactSecrets } from "./trace.js";

const HOST = "127.0.0.1";
const DEFAULT_PORT = 4317;

export async function startCoreServer(
  environment: ReconEnvironment = process.env
): Promise<Server> {
  const port = readPort(environment);
  const app = await createCoreApp({ environment });
  const server = createServer(async (incoming, outgoing) => {
    try {
      const response = await app.fetch(toWebRequest(incoming));
      await writeWebResponse(response, outgoing);
    } catch {
      if (!outgoing.headersSent) {
        outgoing.writeHead(500, { "content-type": "application/json; charset=utf-8" });
      }
      outgoing.end(JSON.stringify(ErrorResponseSchema.parse({ error: "Internal server error." })));
    }
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, HOST, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });
  console.log(`[recon] Core listening on http://${HOST}:${port}`);
  return server;
}

function toWebRequest(incoming: IncomingMessage): Request {
  const method = incoming.method ?? "GET";
  const requestTarget = incoming.url?.startsWith("/") ? incoming.url : `/${incoming.url ?? ""}`;
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (Array.isArray(value)) headers.set(name, value.join(", "));
    else if (value !== undefined) headers.set(name, value);
  }

  const init: RequestInit & { duplex?: "half" } = { method, headers };
  if (method !== "GET" && method !== "HEAD") {
    init.body = Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
    init.duplex = "half";
  }
  return new Request(`http://${HOST}${requestTarget}`, init);
}

async function writeWebResponse(response: Response, outgoing: ServerResponse): Promise<void> {
  const headers = Object.fromEntries(response.headers.entries());
  outgoing.writeHead(response.status, headers);
  if (response.body === null) {
    outgoing.end();
    return;
  }
  outgoing.end(Buffer.from(await response.arrayBuffer()));
}

function readPort(environment: ReconEnvironment): number {
  const raw = environment.RECON_PORT;
  if (raw === undefined) return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("RECON_PORT must be an integer from 1 to 65535.");
  }
  return port;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void startCoreServer().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[recon] ${redactSecrets(message)}`);
    process.exitCode = 1;
  });
}
