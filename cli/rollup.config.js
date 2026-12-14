import json from "@rollup/plugin-json";
import esbuild from "rollup-plugin-esbuild";

export default {
  input: "src/bzr.ts",
  output: { file: "dist/bzr.js", format: "es", banner: "#!/usr/bin/env node" },
  external: [/^node:/, "@bzr/bazaar-mock"],
  plugins: [json(), esbuild({ target: "es2022" })],
};
