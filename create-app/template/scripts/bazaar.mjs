// npm run dev | setup | deploy: the app on the mock, and on a real Bazaar
// through the bzr command line (@bzr/bazaar-cli)
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const [command, env, ...rest] = process.argv.slice(2);
const config = JSON.parse(readFileSync("bazaar.json", "utf8"));
const name = JSON.parse(readFileSync("package.json", "utf8")).name;

/** Runs a command from node_modules/.bin; its output when `capture` */
function run(bin, args, { capture = false, env: extra = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: capture ? ["inherit", "pipe", "inherit"] : "inherit",
      shell: process.platform === "win32",
      env: { ...process.env, ...extra },
    });
    let out = "";
    child.stdout?.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve(out)
        : reject(new Error(`${bin} ${args.join(" ")} failed (${code})`)),
    );
  });
}

switch (command) {
  case "dev": {
    // The mock Bazaar and Vite, both until Ctrl-C
    const port = process.env.PORT ?? "8080";
    const mockPort = process.env.MOCK_PORT ?? "3377";
    const mock = spawn(
      "bzr",
      ["mock", "-p", mockPort, "-u", `http://localhost:${port}`],
      {
        stdio: "inherit",
        shell: process.platform === "win32",
      },
    );
    const vite = spawn("vite", ["--port", port], {
      stdio: "inherit",
      shell: process.platform === "win32",
      env: {
        ...process.env,
        PORT: port,
        VITE_BAZAAR_SERVER: `http://localhost:${mockPort}`,
      },
    });
    const stop = () => {
      mock.kill();
      vite.kill();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    vite.on("close", (code) => {
      mock.kill();
      process.exit(code ?? 0);
    });
    break;
  }
  case "setup": {
    // A dev and a prod app on your account, their IDs in bazaar.json
    config.apps ??= {};
    for (const [key, label] of [
      ["dev", `${name} (dev)`],
      ["prod", name],
    ]) {
      if (config.apps[key]) continue;
      const app = JSON.parse(
        await run("bzr", ["apps", "create", "--name", label, "--json"], {
          capture: true,
        }),
      );
      config.apps[key] = app.id;
      console.log(`${key}: ${app.id} at ${app.siteUrl ?? app.url}`);
    }
    writeFileSync("bazaar.json", JSON.stringify(config, null, 2) + "\n");
    break;
  }
  case "deploy": {
    const id = config.apps?.[env];
    if (!id) {
      console.error(
        `No ${env} app in bazaar.json: npm run setup first (after npx bzr login)`,
      );
      process.exit(2);
    }
    // Built with the app's ID: every Bazaar serves it. (`bzr apps deploy`
    // also puts it in index.html, so any build deploys to any app)
    await run("vite", ["build"], { env: { VITE_BAZAAR_APP_ID: id } });
    await run("bzr", ["apps", "deploy", id, "dist", ...rest]);
    break;
  }
  default:
    console.error(
      "node scripts/bazaar.mjs dev | setup | deploy <dev|prod> [--preview]",
    );
    process.exit(2);
}
