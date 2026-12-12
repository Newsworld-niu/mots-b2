import { existsSync } from "node:fs";

export function routeSlug(route) {
  return (
    route
      .replace(/^#\//, "")
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-|-$/g, "") || "home"
  );
}

/** @param {(path: string) => boolean} [exists] */
export function pickBrowser(custom, bundled, exists = existsSync) {
  return [custom, bundled, "/usr/bin/chromium", "/usr/bin/google-chrome"].find((path) => path && exists(path));
}
