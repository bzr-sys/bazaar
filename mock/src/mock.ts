/**
 * `bzr`: the CLI's commands (cli/index.ts), else the public mock: core, a
 * market without payments, limits from a config file. `bzr mock [options]`
 * and plain `bzr [options]` both start the mock.
 */
import pkg from "../package.json" with { type: "json" };
import { setLimits } from "@bzr/bazaar-server/limits/hooks.ts";
import { setMarket } from "@bzr/bazaar-server/market/hooks.ts";
import { runMock } from "./run.ts";
import { mockMarket, mockMarketExtensions } from "./market.ts";
import { fileLimits, readMockFile, seed } from "./config.ts";
import { cliCommands, runCli } from "./cli/index.ts";

const command = process.argv[2];
if (command === "--version") {
  console.log(pkg.version);
} else if (command != null && cliCommands.has(command)) {
  process.exitCode = await runCli(process.argv.slice(2));
} else {
  // The mock reads its options from argv
  if (command === "mock") process.argv.splice(2, 1);
  setMarket(mockMarket);
  await runMock({
    version: pkg.version,
    help: [
      "npx bzr [mock] [options]",
      " -i app ID. Default 'test'.",
      " -u app URL. Default 'http://localhost:8080'.",
      " -r redirect URI. Can be given several times. Default: the app URL.",
      " -n app name. Default 'Test App'.",
      " -o the app owner's email. Log in with it to manage the app. Default 'owner@example.com'.",
      " -p port. Default 3377.",
      " -c config file: users and their limits, products, purchases (see README).",
      " -h show this help",
      "Example: npx bzr mock -i my_app -u http://localhost:8080 -c bazaar.mock.json",
      "For a real Bazaar server: npx bzr help",
    ],
    configure: async (config, stores, args) => {
      config.extensions = mockMarketExtensions(config);
      if (args.config != null) {
        setLimits(
          fileLimits(await seed(stores, readMockFile(args.config), args)),
        );
      }
    },
  });
}
