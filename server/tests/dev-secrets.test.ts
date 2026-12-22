import { readFileSync } from "node:fs";
import { parse } from "dotenv";

import { devSecretSettings, isProductionMode } from "../utils/dev-secrets.ts";
import { fileUrlSecret } from "./helpers/test-keys.ts";

/** A value from `.env.local`, as dotenv reads it */
function envLocal(name: string): string {
  const file = readFileSync(new URL("../../.env.local", import.meta.url));
  return parse(file)[name]!;
}

const own = { fileUrlSecret: "own-secret-of-32-characters-or-more" };

describe("published dev secrets", () => {
  it("counts unset NODE_ENV as production", () => {
    expect(isProductionMode({})).toBe(true);
    expect(isProductionMode({ NODE_ENV: "production" })).toBe(true);
    expect(isProductionMode({ NODE_ENV: "development" })).toBe(false);
    expect(isProductionMode({ NODE_ENV: "test" })).toBe(false);
  });

  it("accepts own secrets", () => {
    expect(
      devSecretSettings(
        { BAZAAR_DB_TYPE: "postgres", POSTGRES_PASSWORD: "strong" },
        own,
      ),
    ).toEqual([]);
  });

  it("refuses the file URL secret of .env.local, the tests, SDK e2e and mock", () => {
    const mock = readFileSync(
      new URL("../../mock/src/run.ts", import.meta.url),
      "utf8",
    );
    const e2e = readFileSync(
      new URL("../../sdk/test/e2e/setup/constants.ts", import.meta.url),
      "utf8",
    );
    for (const secret of [envLocal("FILE_URL_SECRET"), fileUrlSecret]) {
      expect(devSecretSettings({}, { fileUrlSecret: secret })).toEqual([
        "FILE_URL_SECRET",
      ]);
      expect(mock).toContain(`"${secret}"`);
      expect(e2e).toContain(`"${secret}"`);
    }
  });

  it("refuses the Postgres password bazaar, set or by fallback", () => {
    expect(devSecretSettings({ BAZAAR_DB_TYPE: "postgres" }, own)).toEqual([
      "POSTGRES_PASSWORD",
    ]);
    expect(
      devSecretSettings(
        { APP_DB_TYPE: "postgres", POSTGRES_PASSWORD: "bazaar" },
        own,
      ),
    ).toEqual(["POSTGRES_PASSWORD"]);
    // SQLite never connects with it
    expect(devSecretSettings({}, own)).toEqual([]);
  });
});
