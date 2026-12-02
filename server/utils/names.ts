export const debugPrefix = "bazaar:";

export const envType = {
  prod: 0,
  dev: 1,
  mock: 2,
  test: 3,
} as const;

export type EnvType = (typeof envType)[keyof typeof envType];
