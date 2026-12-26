import { createServer } from "node:http";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { RequestPathError, resolveStaticPath } from "./src/server-policy.mjs";

const ROOT = await realpath(fileURLToPath(new URL(".", import.meta.url)));
const MIME_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"]
]);
const HOST = "127.0.0.1";
const requestedPort = Number(process.env.PORT ?? 4173);
const PORT = Number.isInteger(requestedPort) && requestedPort >= 1024 && requestedPort <= 65535
  ? requestedPort
  : 4173;

function securityHeaders() {
  return {
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cache-Control": "no-store"
  };
}

function send(response, status, body = "", extraHeaders = {}) {
  response.writeHead(status, { ...securityHeaders(), ...extraHeaders });
  response.end(body);
}

const server = createServer(async (request, response) => {
  if (request.url?.split("?", 1)[0] === "/favicon.ico" && (request.method === "GET" || request.method === "HEAD")) {
    send(response, 204);
    return;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    send(response, 405, "Method not allowed.", { Allow: "GET, HEAD" });
    return;
  }

  let target;
  try {
    target = resolveStaticPath(ROOT, request.url ?? "/");
    const actualPath = await realpath(target);
    const rootPrefix = ROOT.endsWith(sep) ? ROOT : ROOT + sep;
    if (actualPath !== ROOT && !actualPath.toLowerCase().startsWith(rootPrefix.toLowerCase())) {
      send(response, 403, "Forbidden.");
      return;
    }
    const info = await stat(actualPath);
    if (!info.isFile()) {
      send(response, 404, "Not found.");
      return;
    }
    const body = await readFile(actualPath);
    const headers = {
      "Content-Type": MIME_TYPES.get(extname(actualPath).toLowerCase()),
      "Content-Length": String(body.byteLength)
    };
    if (request.method === "HEAD") {
      send(response, 200, "", headers);
    } else {
      response.writeHead(200, { ...securityHeaders(), ...headers });
      response.end(body);
    }
  } catch (error) {
    if (error instanceof RequestPathError) {
      send(response, error.statusCode, error.message);
    } else if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
      send(response, 404, "Not found.");
    } else {
      send(response, 500, "The prototype server could not serve this request.");
    }
  }
});

server.on("clientError", (_error, socket) => {
  socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
});

server.listen(PORT, HOST, () => {
  process.stdout.write(`Command Deck prototype: http://${HOST}:${PORT}\n`);
});

function closeServer() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 3000).unref();
}
process.once("SIGINT", closeServer);
process.once("SIGTERM", closeServer);
