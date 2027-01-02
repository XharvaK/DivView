/**
 * Written by every build: the names of its scripts and styles. Those names change with their content,
 * so a deploy that only brings new history files does not count as a new version.
 */
export const VERSION_FILE = "version.json";

export function isVersioned(fileName: string): boolean {
  return /^assets\/.+\.(js|css)$/.test(fileName);
}

/** Whether a page made of `own` files is older than the deployed version, which consists of `deployed`. */
export function isOutdated(own: readonly string[], deployed: unknown): boolean {
  if (!Array.isArray(deployed) || deployed.length === 0) return false;
  return own.some((name) => !deployed.includes(name));
}
