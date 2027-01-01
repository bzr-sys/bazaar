/**
 * The content of this page's `<meta name="{name}">`, if set. Undefined on a
 * server (no `document`): there only options count
 */
export function pageMeta(name: string): string | undefined {
  if (typeof document === "undefined") return undefined;
  const meta = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  return meta?.content === "" ? undefined : meta?.content;
}
