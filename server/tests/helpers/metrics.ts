import type { Counter } from "prom-client";

/** A counter's value for these labels; undefined when the label set doesn't exist */
export async function counted<L extends string>(
  counter: Counter<L>,
  labels: Partial<Record<L, string>> = {},
): Promise<number | undefined> {
  const { values } = await counter.get();
  return values.find((v) =>
    Object.entries(labels).every(
      ([name, value]) => v.labels[name as L] === value,
    ),
  )?.value;
}
