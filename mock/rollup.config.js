import json from "@rollup/plugin-json";
import resolve from "@rollup/plugin-node-resolve";
import esbuild from "rollup-plugin-esbuild";

export default [
  {
    input: "src/mock.ts",
    output: [
      {
        file: "dist/mock.js",
        format: "es",
        banner: "#!/usr/bin/env node",
      },
    ],
    external: [
      "node:fs",
      "node:path",
      "node:url",
      "node:util",
      "node:crypto",
      "node:child_process",
      "node:http",
      "node:os",
      "node:fs/promises",
      "minimist",
      "debug",
      "express",
      "cors",
      "connect-history-api-fallback",
      "@node-oauth/oauth2-server",
      "http",
      "socket.io",
      "uuidv7",
      "lodash",
      "jsonwebtoken",
      "joi",
      "bcryptjs",
    ],
    plugins: [
      resolve({
        // Resolve workspace packages
        resolveOnly: [/^@bzr\//],
      }),
      json(),
      esbuild({
        target: "es2022",
      }),
    ],
  },
];
