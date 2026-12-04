type Labels = Readonly<Record<string, string>>;

function translated(labels: Labels, identifier: string): string | undefined {
  const key = identifier.replaceAll(".", "__");
  return Object.hasOwn(labels, key) ? labels[key] : undefined;
}

function normalizedWords(value: string) {
  return value.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[._\s-]+/g, " ").trim().toLowerCase();
}

/** Prefer an administrator's wording, but render a label copied from a wire key like an unlabeled control. */
export function displayControlName(id: string, configured: string | undefined, labels: Labels): string {
  const explicit = configured?.trim();
  const parts = id.split(".");
  if (explicit && explicit !== id) {
    const localized = translated(labels, explicit);
    if (localized) return localized;
    const words = normalizedWords(explicit);
    const derived = parts.some((_, i) => normalizedWords(parts.slice(i).join(".")) === words);
    if (!derived) return explicit;
  }
  for (let i = 0; i < parts.length; i++) {
    const label = translated(labels, parts.slice(i).join("."));
    if (label) return label;
  }
  if (explicit && explicit !== id && explicit.includes(" ")) return explicit;
  const leaf = (parts.at(-1) || id).replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim();
  return leaf.charAt(0).toUpperCase() + leaf.slice(1);
}
