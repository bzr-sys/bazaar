import { z } from "zod";
import { BazaarToolError } from "../errors.ts";
import { siteFiles } from "../site-files.ts";
import { insideDir, resolvePath } from "./data.ts";
import {
  ownedApp,
  safe,
  text,
  type LocalFiles,
  type ToolModule,
} from "./format.ts";

const appId = z.string().describe("The app id from apps_list");
const WHERE =
  "The files are public at the app's site address (siteUrl), replacing what was served there; unknown paths serve index.html unless the app's single-page mode is off. The deploy before it is kept and can be served again from the app's settings in the dashboard.";

/** apps_deploy: a folder on this computer (`files`), or a link to send one to (`publicUrl`) */
export const register: ToolModule = (server, ctx) => {
  if (ctx.files) registerFolder(server, ctx, ctx.files);
  else if (ctx.publicUrl != null) registerLink(server, ctx, ctx.publicUrl);
};

const registerLink = (
  server: Parameters<ToolModule>[0],
  ctx: Parameters<ToolModule>[1],
  publicUrl: string,
) => {
  server.registerTool(
    "apps_deploy",
    {
      description: `Publishes a Bazaar app's website from a folder of built files. Returns a one-time upload link and the shell command that sends the folder there: run it where the files are, so you never write out their contents. Needs a shell that can reach Bazaar. ${WHERE}`,
      inputSchema: { appId },
      annotations: {
        title: "Publish app",
        readOnlyHint: false,
        destructiveHint: false,
      },
    },
    safe(async ({ appId }) => {
      const app = await ownedApp(ctx, appId);
      const link = await (await ctx.auth.dashboard()).uploadLink(appId);
      const url = `${publicUrl.replace(/\/+$/, "")}${link.path}`;
      return text(
        [
          `To publish "${app.name}" (${app.id}), run this with the built folder (the one with index.html at its top, often dist) in place of DIST:`,
          "",
          `tar -czf - -C DIST . | curl -sS -T - "${url}"`,
          "",
          `It prints the deploy with the address it is served at (url), or a message saying what is wrong. Hidden files stay out. Nothing is published until you run it.`,
          `The link works once, until ${link.expiresAt}, and lets anyone who has it publish this app's site: don't share or save it. Call apps_deploy again for another.`,
        ].join("\n"),
      );
    }),
  );
};

const registerFolder = (
  server: Parameters<ToolModule>[0],
  ctx: Parameters<ToolModule>[1],
  files: LocalFiles,
) => {
  server.registerTool(
    "apps_deploy",
    {
      description: `Publishes a Bazaar app's website from a folder of built files on this computer. ${WHERE} Hidden files stay out.`,
      inputSchema: {
        appId,
        dir: z
          .string()
          .describe(
            "The built folder, with index.html at its top (often dist): an absolute path, or one starting with ~",
          ),
      },
      annotations: {
        title: "Publish app",
        readOnlyHint: false,
        destructiveHint: true,
      },
    },
    safe(async ({ appId, dir }) => {
      const from = resolvePath(dir);
      if (
        insideDir(files.protectedDir, from) ||
        insideDir(from, files.protectedDir)
      )
        throw new BazaarToolError(
          "local",
          `Refusing to publish ${from}: the Bazaar login is kept there.`,
        );
      const app = await ownedApp(ctx, appId);
      const found = await siteFiles(from);
      if (!found.some((f) => f.path === "index.html"))
        throw new BazaarToolError(
          "local",
          `No index.html at the top of ${from}: pass the built folder.`,
        );
      const done = await (await ctx.auth.dashboard()).deploy(appId, found);
      return text(
        `Published ${found.length} files of "${app.name}" (${app.id})${done.url != null ? ` at ${done.url}` : ""}. Deploy ${done.id}.`,
      );
    }),
  );
};
