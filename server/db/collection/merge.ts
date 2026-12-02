import _ from "lodash";

/**
 * What `updateOne` does on every backend: merges `changes` into `doc`, in
 * place. Nested objects merge, anything else replaces.
 */
export function mergeDoc(
  doc: Record<string, unknown>,
  changes: Record<string, unknown>,
): Record<string, unknown> {
  return _.mergeWith(doc, changes, (a: unknown, b: unknown) =>
    // Only an object merges into an object; lodash would merge into an array
    _.isArray(a) || _.isArray(b) ? b : undefined,
  );
}
