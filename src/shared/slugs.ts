export interface SlugItemInput {
  name: string;
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function slugifyName(name: string): string {
  const cleaned = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’`]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "item";
}

function lastSegment(id: string): string {
  const parts = id.split("/");
  return parts[parts.length - 1] ?? id;
}

function commonPrefixLength(values: readonly string[]): number {
  if (values.length < 2) return 0;
  let prefix = values[0]!;
  for (let i = 1; i < values.length; i++) {
    const v = values[i]!;
    let len = 0;
    while (len < prefix.length && len < v.length && prefix[len] === v[len]) {
      len++;
    }
    prefix = prefix.slice(0, len);
    if (!prefix) return 0;
  }
  return prefix.length;
}

export function buildSlugMap(itemsMeta: Readonly<Record<string, SlugItemInput>>): Record<string, string> {
  const groups = new Map<string, string[]>();
  const allIds = Object.keys(itemsMeta).sort((a, b) => a.localeCompare(b));

  for (const id of allIds) {
    const base = slugifyName(itemsMeta[id]?.name ?? id);
    const list = groups.get(base) ?? [];
    list.push(id);
    groups.set(base, list);
  }

  const out: Record<string, string> = {};
  const used = new Set<string>();

  const claim = (candidate: string): string => {
    const clean = SLUG_RE.test(candidate) ? candidate : slugifyName(candidate);
    if (!used.has(clean)) {
      used.add(clean);
      return clean;
    }
    let n = 2;
    while (used.has(`${clean}-${n}`)) n++;
    const next = `${clean}-${n}`;
    used.add(next);
    return next;
  };

  for (const [base, ids] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (ids.length === 1) {
      out[ids[0]!] = claim(base);
      continue;
    }

    const tails = ids.map((id) => lastSegment(id));
    const cp = commonPrefixLength(tails);
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!;
      const rawSuffix = tails[i]!.slice(cp);
      const suffix = rawSuffix ? slugifyName(rawSuffix) : "";
      const candidate = suffix && suffix !== "item" ? `${base}-${suffix}` : base;
      out[id] = claim(candidate);
    }
  }

  return out;
}
