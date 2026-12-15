import { existsSync } from "node:fs";
import { resolve } from "node:path";

export const PROJECT_ROOT = resolve(import.meta.dirname, "..");

/** @param {string} route */
export function routeSlug(route) {
  return (
    route
      .replace(/^#\//, "")
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-|-$/g, "") || "home"
  );
}

/**
 * Resolve a route against the local server base URL and reject malformed or cross-origin routes.
 * @param {string} baseUrl
 * @param {string} route
 */
export function resolveRouteUrl(baseUrl, route) {
  if (typeof route !== "string" || !route.length || route.trim() !== route || /[\u0000-\u001f\u007f]/.test(route)) {
    throw new Error(`Invalid route: ${JSON.stringify(route)}`);
  }
  let base;
  let resolved;
  try {
    base = new URL(baseUrl);
    resolved = new URL(route, base);
  } catch {
    throw new Error(`Invalid route URL: ${JSON.stringify(route)}`);
  }
  if (
    resolved.origin !== base.origin ||
    (resolved.protocol !== "http:" && resolved.protocol !== "https:") ||
    resolved.username ||
    resolved.password
  ) {
    throw new Error(`Cross-origin or disallowed route: ${JSON.stringify(route)}`);
  }
  return resolved.href;
}

/**
 * Validate a CLI route before starting the local server (rejects explicit origins/schemes too).
 * @param {string} route
 */
export function isValidLocalRoute(route) {
  try {
    resolveRouteUrl("http://127.0.0.1:1/", route);
    resolveRouteUrl("http://127.0.0.1:2/", route);
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {string | undefined} custom
 * @param {string | undefined} bundled
 * @param {(path: string) => boolean} [exists]
 */
export function pickBrowser(custom, bundled, exists = existsSync) {
  return [custom, bundled, "/usr/bin/chromium", "/usr/bin/google-chrome"].find((path) => path && exists(path));
}
