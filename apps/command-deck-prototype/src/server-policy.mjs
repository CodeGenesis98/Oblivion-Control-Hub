import { extname, resolve, sep } from "node:path";

const ALLOWED_EXTENSIONS = new Set([".html", ".css", ".js", ".mjs"]);

export class RequestPathError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = "RequestPathError";
    this.statusCode = statusCode;
  }
}

export function resolveStaticPath(rootDirectory, requestUrl) {
  let parsed;
  try {
    parsed = new URL(requestUrl, "http://127.0.0.1");
  } catch {
    throw new RequestPathError(400, "Malformed request URL.");
  }

  let pathname;
  try {
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    throw new RequestPathError(400, "Malformed path encoding.");
  }

  if (pathname.includes("\\") || pathname.includes("\0")) {
    throw new RequestPathError(400, "Invalid path separator.");
  }

  if (pathname.split("/").some((segment) => segment === "..")) {
    throw new RequestPathError(403, "Path traversal is not permitted.");
  }

  const relativePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const target = resolve(rootDirectory, relativePath);
  const root = resolve(rootDirectory);
  const rootPrefix = root.endsWith(sep) ? root : root + sep;
  const normalizedRoot = root.toLowerCase();
  const normalizedTarget = target.toLowerCase();

  if (normalizedTarget !== normalizedRoot && !normalizedTarget.startsWith(rootPrefix.toLowerCase())) {
    throw new RequestPathError(403, "Path is outside the prototype root.");
  }

  if (!ALLOWED_EXTENSIONS.has(extname(target).toLowerCase())) {
    throw new RequestPathError(403, "This file type is not served by the prototype.");
  }

  return target;
}
