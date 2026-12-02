import pluginVue from "eslint-plugin-vue";
import vueTsEslintConfig from "@vue/eslint-config-typescript";
import skipFormatting from "@vue/eslint-config-prettier/skip-formatting";
import { sharedRules } from "../eslint.base.js";

export default [
  {
    ignores: ["dist/", "node_modules/", "*.config.js"],
  },
  ...pluginVue.configs["flat/essential"],
  ...vueTsEslintConfig(),
  {
    files: ["**/*.ts", "**/*.vue"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: [".vue"],
      },
    },
    rules: { ...sharedRules },
  },
  {
    files: ["src/**/*.ts", "src/**/*.vue"],
    ignores: ["src/utils/token.ts", "src/**/*.test.ts"],
    rules: {
      "no-restricted-syntax": [
        ...sharedRules["no-restricted-syntax"],
        {
          selector:
            "CallExpression[callee.object.name='localStorage'][arguments.0.value='token'], CallExpression[callee.object.property.name='localStorage'][arguments.0.value='token']",
          message:
            "The login token has one owner: use isLoggedIn(), getToken(), setToken() or clearToken() from @/utils/token.",
        },
      ],
    },
  },
  skipFormatting,
];
