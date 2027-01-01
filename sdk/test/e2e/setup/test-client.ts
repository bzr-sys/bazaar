import { BazaarApp, type Rules } from "../../../src/index";
import { authenticateUser, type AuthResult } from "./auth";
import { APP_ID, BAZAAR_URI, LOGIN_REDIRECT_URI } from "./constants";

export interface TestClient {
  bzr: BazaarApp;
  userId: string;
  auth: AuthResult;
}

let userCounter = 0;
const workerSuffix = Math.random().toString(36).slice(2, 8);

export function uniqueEmail(prefix: string): string {
  return `${prefix}-${++userCounter}-${workerSuffix}@test.com`;
}

export function uniqueHandle(prefix: string): string {
  // Handles are at most 15 characters, so keep the suffix short
  return `${prefix}${++userCounter}${workerSuffix.slice(0, 4)}`
    .slice(0, 15)
    .toLowerCase();
}

export function uniqueCollectionName(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export async function createTestClient(
  options: {
    email?: string;
    handle?: string;
    name?: string;
    rules?: Rules;
  } = {},
): Promise<TestClient> {
  const email = options.email || uniqueEmail("user");
  const handle = options.handle || uniqueHandle("user");
  const name = options.name || "Test User";

  const auth = await authenticateUser({ email, handle, name });

  // Set token in localStorage BEFORE constructing BazaarApp
  // because API.connect() reads it in the constructor
  localStorage.setItem("bazaar_token", auth.accessToken);
  localStorage.setItem("bazaar_api_uri", BAZAAR_URI);

  // Create BazaarApp and wait for API connection
  let resolveFn: () => void;
  let rejectFn: (err: Error) => void;
  const connected = new Promise<void>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });

  const timeout = setTimeout(
    () => rejectFn(new Error("BazaarApp connection timeout")),
    10000,
  );

  const bzr = new BazaarApp({
    appId: APP_ID,
    bazaarUri: BAZAAR_URI,
    loginRedirectUri: LOGIN_REDIRECT_URI,
    rules: options.rules,
    onApiConnect: async () => {
      clearTimeout(timeout);
      resolveFn();
    },
    onApiConnectError: async (_bzr, message) => {
      clearTimeout(timeout);
      rejectFn(new Error(`API connection error: ${message}`));
    },
  });

  await connected;

  return { bzr, userId: auth.userId, auth };
}
