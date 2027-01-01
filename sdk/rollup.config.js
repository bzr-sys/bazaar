import nodePolyfills from "rollup-plugin-polyfill-node";
import resolve from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import babel from "@rollup/plugin-babel";
import typescript from "@rollup/plugin-typescript";
import replace from "@rollup/plugin-replace";
import terser from "@rollup/plugin-terser";
import pkg from "./package.json" with { type: "json" };

/**
 * @type {import('rollup').RollupOptions}
 */
const config = [
  // An ES6 module export, the main export
  {
    input: {
      index: "src/index.ts",
      "types/index": "src/types/index.ts",
      "vue/index": "src/vue/index.ts",
      "react/index": "src/react/index.ts",
    },
    output: [
      {
        dir: "dist",
        format: "esm",
        exports: "auto",
        entryFileNames: (chunkInfo) =>
          chunkInfo.name === "index" ? "bazaar.esm.js" : "[name].js",
      },
    ],
    external: ["@badgateway/oauth2-client", "socket.io-client", "vue", "react"],
    plugins: [
      typescript(),
      babel({
        exclude: ["node_modules/**"],
        babelHelpers: "bundled",
      }),
    ],
  },
  // An IIFE export with bundled deps for conveniently using with a script tag
  {
    input: "src/index.ts", // entry point
    output: [
      {
        name: "BazaarApp",
        file: pkg.unpkg,
        format: "iife",
        footer: "BazaarApp = BazaarApp.BazaarApp;",
      },
    ],
    plugins: [
      nodePolyfills(),
      resolve({ browser: true }),
      commonjs(),
      typescript(),
      babel({
        exclude: ["node_modules/**"],
        babelHelpers: "bundled",
      }),
      replace({
        "process.env.NODE_ENV": JSON.stringify(
          process.env.NODE_ENV || "production",
        ),
        preventAssignment: true,
      }),
      terser(),
    ],
  },
];

export default config;
