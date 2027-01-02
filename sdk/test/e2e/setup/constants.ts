// Another suite on the same SDK (the cloud's) sets its own
export const MOCK_PORT = Number(process.env.BAZAAR_E2E_PORT) || 3399;
export const BAZAAR_URI = `http://localhost:${MOCK_PORT}`;
export const APP_ID = "test";
export const APP_URL = "http://localhost:8080";
export const REDIRECT_URIS = ["http://localhost:8080"];
export const LOGIN_REDIRECT_URI = "http://localhost:8080";

export const FILE_URL_SECRET = "dev-file-url-secret-published-in-this-repo";
/** The e2e server's routes that write products and purchases (setup/server.ts) */
export const ROWS_PATH = "/e2e";
