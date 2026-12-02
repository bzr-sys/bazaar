import { startServer, stopServer } from "./setup/server";

export async function setup() {
  await startServer();
}

export async function teardown() {
  await stopServer();
}
