/**
 * Decision rules as data. A rule names, for some dimensions of a case, the
 * values it holds for; dimensions it leaves out don't matter to it. Specs
 * check that exactly one rule holds for every case (`checkRules`), and the
 * docs show the rules as tables (spec/doc.ts).
 */

export type Dims = Record<string, readonly string[]>;
export type Case<D extends Dims> = { [K in keyof D]: D[K][number] };

export interface Rule<D extends Dims, T> {
  id: string;
  text: string;
  when: { [K in keyof D]?: readonly D[K][number][] };
  then: T;
}

export function holds<D extends Dims, T>(rule: Rule<D, T>, c: Case<D>) {
  return Object.entries(rule.when).every(([dim, values]) =>
    (values as readonly string[]).includes(c[dim]!),
  );
}

/** The one rule that holds for `c` */
export function decide<D extends Dims, T>(
  rules: readonly Rule<D, T>[],
  c: Case<D>,
): Rule<D, T> {
  const held = rules.filter((r) => holds(r, c));
  if (held.length !== 1) {
    const ids = held.map((r) => r.id).join(", ") || "none";
    throw new Error(`${JSON.stringify(c)}: rules ${ids} hold, not one`);
  }
  return held[0]!;
}

/** Every case of `dims` */
export function cases<D extends Dims>(dims: D): Case<D>[] {
  return Object.entries(dims).reduce<Record<string, string>[]>(
    (acc, [dim, values]) =>
      acc.flatMap((c) => values.map((v) => ({ ...c, [dim]: v }))),
    [{}],
  ) as Case<D>[];
}

/** Exactly one rule holds for every case, and every rule for some */
export function checkRules<D extends Dims, T>(
  dims: D,
  rules: readonly Rule<D, T>[],
): void {
  const used = new Set(cases(dims).map((c) => decide(rules, c).id));
  const dead = rules.filter((r) => !used.has(r.id)).map((r) => r.id);
  if (dead.length > 0) throw new Error(`rules ${dead.join(", ")} never hold`);
}
