// No imports: the dashboard imports this to preview a new app's slug

/** Characters of the random end of a generated slug */
export const SLUG_SUFFIX_LENGTH = 5;

/** An app name as the start of a slug: lowercase, at most 50 characters; `app` if nothing's left */
export function slugBase(name: string): string {
  const base = name
    // é → e: the accent becomes a mark of its own, then goes
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 50)
    .replace(/-+$/, "");
  return base === "" ? "app" : base;
}
