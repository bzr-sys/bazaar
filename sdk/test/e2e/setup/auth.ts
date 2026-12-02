import { BAZAAR_URI, APP_ID, LOGIN_REDIRECT_URI } from "./constants";

export interface AuthResult {
  accessToken: string;
  refreshToken: string;
  userId: string;
  jwtToken: string;
}

export async function authenticateUser(options: {
  email: string;
  handle: string;
  name: string;
}): Promise<AuthResult> {
  // Step 1: Dev login (creates user if new, returns JWT directly)
  const loginRes = await fetch(`${BAZAAR_URI}/api/v1/auth/dev-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: options.email,
      handle: options.handle,
      name: options.name,
    }),
  });
  if (!loginRes.ok) {
    throw new Error(
      `dev-login failed: ${loginRes.status} ${await loginRes.text()}`,
    );
  }
  const loginData = await loginRes.json();
  const jwtToken = loginData.token;
  const userId = loginData.user.id;

  // Step 2: Authorize the app (get authorization code)
  const authorizeRes = await fetch(`${BAZAAR_URI}/api/v1/oauth2/authorize`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${jwtToken}`,
    },
    body: JSON.stringify({
      client_id: APP_ID,
      redirect_uri: LOGIN_REDIRECT_URI,
      response_type: "code",
      state: "test-state",
      scope: "openid profile email",
    }),
  });
  if (!authorizeRes.ok) {
    throw new Error(
      `authorize failed: ${authorizeRes.status} ${await authorizeRes.text()}`,
    );
  }
  const authorizeData = await authorizeRes.json();
  if (authorizeData.error) {
    throw new Error(`authorize error: ${authorizeData.error.message}`);
  }
  const authorizationCode = authorizeData.data.authorizationCode;

  // Step 3: Exchange authorization code for access token
  // OAuth2 token endpoint requires application/x-www-form-urlencoded
  const tokenBody = new URLSearchParams({
    grant_type: "authorization_code",
    code: authorizationCode,
    client_id: APP_ID,
    redirect_uri: LOGIN_REDIRECT_URI,
  });
  const tokenRes = await fetch(`${BAZAAR_URI}/api/v1/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: tokenBody.toString(),
  });
  if (!tokenRes.ok) {
    throw new Error(
      `token exchange failed: ${tokenRes.status} ${await tokenRes.text()}`,
    );
  }
  const tokenData = await tokenRes.json();

  return {
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token,
    userId,
    jwtToken,
  };
}
