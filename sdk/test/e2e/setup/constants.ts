// Another suite on the same SDK (the cloud's) sets its own
export const MOCK_PORT = Number(process.env.BAZAAR_E2E_PORT) || 3399;
export const BAZAAR_URI = `http://localhost:${MOCK_PORT}`;
/** Another server on the same stores, taking the first one's server tokens */
export const OTHER_URI = `http://localhost:${MOCK_PORT + 1}`;
export const APP_ID = "test";
export const APP_URL = "http://localhost:8080";
export const REDIRECT_URIS = ["http://localhost:8080"];
export const LOGIN_REDIRECT_URI = "http://localhost:8080";

export const FILE_URL_SECRET = "dev-file-url-secret-published-in-this-repo";
