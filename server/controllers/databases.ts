import { getAppIdFromDb, isDbOwner } from "../db/names.ts";
import { storageBytes } from "../utils/space.ts";
import { createRestHandler, sendResult } from "./handler-factory.ts";

export const listDatabases = createRestHandler(
  {},
  async ({ userId, stores, appData, res }) => {
    const databases = await appData.list();
    const usersDatabaseNames = databases.filter((dbName) =>
      isDbOwner(dbName, userId),
    );

    const usersDatabases = await Promise.all(
      usersDatabaseNames.map(async (dbName) => {
        const appId = getAppIdFromDb(dbName);

        const appResult = await stores.apps.getById(appId);
        const app = appResult.success ? appResult.value : null;
        const appDbResult = await appData.open(dbName);
        if (!appDbResult.success) return null;
        const appDb = appDbResult.value.db;
        const tmpDB = {
          appId: appId,
          name: dbName,
          bytes: storageBytes(await appDb.getStats?.()),
        };

        if (!app) {
          return {
            ...tmpDB,
            error: "App does not exist",
          };
        }

        return {
          ...tmpDB,
          appName: app.name,
          appUrl: app.url,
          appIconUrl: app.listing?.iconUrl,
          appDeleted: !!app.deletedAt,
        };
      }),
    );

    res.send(usersDatabases.filter(Boolean));
  },
);

export const deleteDatabase = createRestHandler(
  {},
  async ({ userId, appData, req, res }) => {
    const databaseName = req.params.databaseName!;

    // Make sure user is owner before deleting
    if (!isDbOwner(databaseName, userId)) {
      res.status(400).send({ message: "You do not own this database" });
      return;
    }

    await appData.drop(databaseName);

    res.status(200).send({ name: databaseName });
  },
);

export const downloadDatabase = createRestHandler(
  {},
  async ({ userId, appData, req, res }) => {
    const databaseName = req.params.databaseName!;

    // Make sure user is owner before deleting
    if (!isDbOwner(databaseName, userId)) {
      res.status(400).send({ message: "You do not own this database" });
      return;
    }

    const appDbResult = await appData.open(databaseName);
    if (!appDbResult.success) {
      res.status(404).send({ message: appDbResult.error.message });
      return;
    }
    const appDb = appDbResult.value.db;
    const collections = sendResult(res, await appDb.schema.listCollections());
    if (collections === null) return;
    const data: Record<string, unknown> = {};
    for (const collectionName of collections) {
      const all = sendResult(res, await appDb.getAll(collectionName));
      if (all === null) return;
      data[collectionName] = all;
    }

    res.status(200).send(data);
  },
);
