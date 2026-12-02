/**
 * Shared ESLint rules for all TypeScript packages.
 * Import and spread into each package's eslint.config.js.
 */
export const sharedRules = {
  "@typescript-eslint/no-explicit-any": "error",
  "@typescript-eslint/no-unused-vars": [
    "error",
    {
      argsIgnorePattern: "^_",
      varsIgnorePattern: "^_",
      caughtErrorsIgnorePattern: "^_",
    },
  ],
  "@typescript-eslint/no-floating-promises": "error",
  "@typescript-eslint/no-misused-promises": "error",
  "@typescript-eslint/strict-boolean-expressions": "error",
  "prefer-const": ["error", { destructuring: "all" }],
  "no-restricted-syntax": [
    "error",
    {
      selector:
        "CallExpression[callee.name='unwrap'], CallExpression[callee.property.name='unwrap']",
      message:
        "unwrap() throws. Check `result.success` and return or handle `result.error` (tests may unwrap).",
    },
  ],
};
