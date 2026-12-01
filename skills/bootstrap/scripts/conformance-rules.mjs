import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const MODULES_DIR = fileURLToPath(new URL("../modules", import.meta.url));

/**
 * Each module's `requiredChecks`, read from its manifest, keyed by module name in name order.
 * @param {string} modulesDir
 */
export function generateRequiredChecks(modulesDir = MODULES_DIR) {
  const names = readdirSync(modulesDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();
  return Object.fromEntries(
    names.map(name => {
      const manifest = JSON.parse(readFileSync(join(modulesDir, name, "manifest.json"), "utf8"));
      return [name, manifest.requiredChecks ?? []];
    }),
  );
}
