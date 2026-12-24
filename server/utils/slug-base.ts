// No imports: the dashboard imports this to preview a new app's slug, and
// handles share its rule on our name

/** Characters of the random end of a generated slug */
export const SLUG_SUFFIX_LENGTH = 5;

const brands = ["bazaar", "bzr"];

/** Words that, next to our name, make a name look like it speaks for us */
const roles = [
  "official",
  "support",
  "help",
  "team",
  "staff",
  "admin",
  "mod",
  "security",
  "billing",
  "verified",
];

/**
 * A handle or slug that starts with our name, or pairs it with a role.
 * Compared lowercase, without `_` and `-`, so `b-zr` is `bzr`
 */
export function speaksForUs(name: string): boolean {
  const n = name.toLowerCase().replace(/[-_]/g, "");
  if (brands.some((b) => n.startsWith(b))) return true;
  return brands.some((b) => n.includes(b)) && roles.some((r) => n.includes(r));
}

/**
 * An app name as the start of a slug: lowercase, at most 24 characters, so
 * with `-` and the suffix at most 30. `app` if nothing's left, or if it would
 * speak for us
 */
export function slugBase(name: string): string {
  const base = name
    // é → e: the accent becomes a mark of its own, then goes
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 24)
    .replace(/-+$/, "");
  return base === "" || speaksForUs(base) ? "app" : base;
}
