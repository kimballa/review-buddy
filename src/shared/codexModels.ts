// Codex lists only versioned models, so ReviewBuddy resolves a family name such as `sol` itself.

const FAMILIES: ReadonlySet<string> = new Set(["astra", "sol", "terra", "luna"]);

/** Whether a configured model names a family rather than one version. */
export function isModelFamily(name: string): boolean {
  return FAMILIES.has(name);
}

/**
 * Finds the highest version of a family, whatever order the models are listed in.
 *
 * @param family Family name, e.g. `sol`.
 * @param models Model IDs, e.g. `gpt-6.2-sol`.
 * @returns The model, or undefined when the family has none.
 */
export function newestModel(family: string, models: readonly string[]): string | undefined {
  return models
    .flatMap((model) => {
      const [, version, name] = /^gpt-(\d+(?:\.\d+)*)-([a-z]+)$/.exec(model) ?? [];
      return name === family ? [{ model, version }] : [];
    })
    .sort((a, b) => a.version.localeCompare(b.version, "en", { numeric: true }))
    .at(-1)?.model;
}
