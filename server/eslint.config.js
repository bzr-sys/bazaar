import tseslint from "typescript-eslint";
import { sharedRules } from "../eslint.base.js";

export default tseslint.config(
  {
    ignores: ["dist/", "node_modules/", "coverage/", "**/*.js"],
  },
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        project: "./tsconfig.eslint.json",
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      ...sharedRules,
      "no-unused-vars": "off",
      "@typescript-eslint/no-this-alias": "off",
      "@typescript-eslint/no-namespace": "off",
      "no-inner-declarations": "off",
    },
  },
  {
    // App data goes through appdata/index.ts, which checks permissions
    ignores: ["appdata/**", "db/**", "tests/**"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "**/appdata/*",
                "!**/appdata/index.ts",
                "**/appdb/stores.ts",
              ],
              message: "Open app data through appdata/index.ts.",
              allowTypeImports: true,
            },
          ],
        },
      ],
    },
  },
  {
    // Another user's email goes out only through utils/shown.ts. Not here:
    // email recipients for the provider, and new users' own login email
    files: ["api/**/*.ts", "controllers/**/*.ts"],
    ignores: ["api/email.ts", "controllers/workos-auth.ts"],
    rules: {
      "no-restricted-syntax": [
        ...sharedRules["no-restricted-syntax"],
        {
          selector:
            "Property[key.name='email'][value.property.name='email'], AssignmentExpression[left.property.name='email'][right.property.name='email']",
          message:
            "A user's email goes to themselves or connected contacts only: use userFor() from utils/shown.ts.",
        },
      ],
    },
  },
  {
    // Throwing on a failed Result is fine where a throw fails the run
    files: ["tests/**/*.ts", "perf/**/*.ts"],
    rules: { "no-restricted-syntax": "off" },
  },
  {
    files: ["tests/**/*.ts"],
    languageOptions: {
      globals: {
        describe: "readonly",
        it: "readonly",
        expect: "readonly",
        beforeAll: "readonly",
        afterAll: "readonly",
        beforeEach: "readonly",
        afterEach: "readonly",
      },
    },
  },
);
