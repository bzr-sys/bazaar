// @ts-nocheck - server modules are plain JS
import { server } from "@bzr/bazaar-server/server.js";
import { getMockDbFactory } from "@bzr/bazaar-server/db/mock.js";
import { AppData } from "@bzr/bazaar-server/appdata.js";
import { createBazaarStores } from "@bzr/bazaar-server/bazaar/stores.js";
import { createLocalStores } from "@bzr/bazaar-server/bazaar/local.js";
import { migrateBazaar } from "@bzr/bazaar-server/db/migrate.js";
import { mockWatchdog } from "@bzr/bazaar-server/utils/watchdog.js";
import { envType } from "@bzr/bazaar-server/utils/names.js";
import { mockEmail } from "@bzr/bazaar-server/email/mock.js";
import { getFsBlobStore } from "@bzr/bazaar-server/blob/fs.js";
import fs from "node:fs";

import {
  MOCK_PORT,
  APP_ID,
  APP_URL,
  REDIRECT_URIS,
  FILE_URL_SECRET,
  BAZAAR_URI,
  OTHER_URI,
} from "./constants";

let httpServer: any;
let otherServer: any;
let blobDir: string;

export async function startServer(): Promise<void> {
  const factory = getMockDbFactory();
  const bazaar = await factory.openTable("bazaar");
  const stores = createBazaarStores(createLocalStores(bazaar), () => appData);
  const appData = new AppData(factory, stores);
  const migrated = await migrateBazaar(bazaar);
  if (!migrated.success) throw new Error(migrated.error.message);

  // Register mock app
  const inserted = await stores.apps.insert({
    id: APP_ID,
    ownerId: "test",
    name: "Test App",
    url: APP_URL,
    redirectUris: REDIRECT_URIS,
  });
  if (!inserted.success) throw new Error(inserted.error.message);

  blobDir = `/tmp/bazaar-e2e-blobs-${Date.now()}`;

  const config = {
    env: envType.mock,
    stores,
    appData,
    watchdog: mockWatchdog(),
    email: {
      ...mockEmail,
      api: {
        ...mockEmail.api,
        isSenderVerified: async () => true,
      },
    },
    fileUrlSecret: FILE_URL_SECRET,
    frontendDir: import.meta.dirname || ".",
    version: "test",
    getDataLocation: async (_opts) => undefined,
    blobStore: getFsBlobStore(blobDir),
  };
  httpServer = server({ ...config, publicUrl: () => BAZAAR_URI });
  otherServer = server({
    ...config,
    publicUrl: () => OTHER_URI,
    trustsIssuer: (iss: string) => iss === BAZAAR_URI,
  });

  await new Promise<void>((resolve) => {
    httpServer.listen(MOCK_PORT, () => {
      console.log(`E2E mock server started on port ${MOCK_PORT}`);
      resolve();
    });
  });
  await new Promise<void>((resolve) =>
    otherServer.listen(MOCK_PORT + 1, resolve),
  );
}

export async function stopServer(): Promise<void> {
  otherServer?.close();
  if (httpServer) {
    await new Promise<void>((resolve, reject) => {
      httpServer.close((err: any) => {
        if (err) reject(err);
        else resolve();
      });
    });
    console.log("E2E mock server stopped");
  }
  if (blobDir && fs.existsSync(blobDir)) {
    fs.rmSync(blobDir, { recursive: true });
  }
}
