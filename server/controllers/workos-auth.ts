import { listUsers } from "../peer/registry.ts";
import type {
  Request,
  Response,
  ServerConfig,
  UserRecord,
} from "../types/index.ts";

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { WorkOS } from "@workos-inc/node";
import debug from "debug";
import jwt from "jsonwebtoken";

import { debugPrefix, envType } from "../utils/names.ts";
import { isProfileComplete, missingProfileFields } from "../utils/profile.ts";
import {
  dashboardToken,
  handleUserLoginSideEffects,
  handleValidation,
} from "./login.ts";
import { validateBody } from "../errors/validation.ts";
import Joi from "joi";
import { createRestHandler } from "./handler-factory.ts";
import { claimHandle } from "../utils/handles.ts";
import type { Result } from "../types/result.ts";
import { ok, err } from "../types/result.ts";
import { ownUser } from "../utils/shown.ts";
import {
  createUser,
  emailTakenMessage,
  localAccountByEmail,
} from "../utils/users.ts";

const debugAuth = debug(debugPrefix + "auth");

function getWorkOS(config: ServerConfig): WorkOS {
  if (!config.workos) {
    throw new Error("WorkOS is not configured");
  }
  return new WorkOS(config.workos.apiKey);
}

/** The AuthKit `state` for a nonce the browser keeps */
export function loginState(nonce: string): string {
  return createHash("sha256").update(nonce).digest("base64url");
}

export const staleLoginMessage =
  "Sign-in expired or started in another browser. Try again.";

/**
 * A callback's code and nonce, once its `state` is this browser's: the
 * hash of the nonce it kept (else login CSRF)
 */
export function callbackLogin(
  body: Record<string, unknown>,
): Result<
  { code: string; nonce: string },
  { status: number; message: string }
> {
  const { code, state, nonce } = body;
  if (typeof code !== "string" || code === "") {
    return err({ status: 400, message: "Missing code parameter" });
  }
  if (
    typeof state !== "string" ||
    typeof nonce !== "string" ||
    !secretMatches(loginState(nonce), state)
  ) {
    return err({ status: 400, message: staleLoginMessage });
  }
  return ok({ code, nonce });
}

/**
 * GET /auth/workos — returns the WorkOS AuthKit authorization URL and a
 * nonce. The browser keeps the nonce; the URL carries its hash as `state`.
 * The callback needs both, so a callback URL from someone else's login
 * (login CSRF) is refused. Stateless: any server can check it.
 */
export const initiateAuth = function (config: ServerConfig) {
  return (_req: Request, res: Response) => {
    const workos = getWorkOS(config);
    const nonce = randomBytes(32).toString("base64url");
    const authorizationUrl = workos.userManagement.getAuthorizationUrl({
      provider: "authkit",
      clientId: config.workos!.clientId,
      redirectUri: config.workos!.redirectUri,
      state: loginState(nonce),
    });
    res.json({ url: authorizationUrl, nonce });
  };
};

export const unverifiedEmailMessage =
  "Email address not verified. Verify it when signing in, then try again.";

/** The WorkOS user fields a login needs */
export interface WorkOSUser {
  id: string;
  email: string;
  emailVerified: boolean;
  firstName?: string | null;
  lastName?: string | null;
  /** Ends this login's WorkOS session, then back to the dashboard */
  logoutUrl?: string;
}

export interface LoginAnswer {
  token: string;
  needsOnboarding: boolean;
  /** The API the dashboard should talk to (`config.publicUrl()`) */
  apiUrl?: string;
  /**
   * Where logging out sends the browser. Dropping the Bazaar token alone
   * keeps the WorkOS session: the next login is the same user, unasked.
   */
  logoutUrl?: string;
}

/** Log in the user with this WorkOS account's email, creating them if new */
export async function workosLogin(
  config: ServerConfig,
  workosUser: WorkOSUser,
  userIp?: string,
): Promise<Result<LoginAnswer, { status: number; message: string }>> {
  return emailLogin(
    config,
    {
      email: workosUser.email,
      emailVerified: workosUser.emailVerified,
      name:
        [workosUser.firstName, workosUser.lastName].filter(Boolean).join(" ") ||
        undefined,
      link: { workosUserId: workosUser.id, authProvider: "workos" },
      logoutUrl: workosUser.logoutUrl,
    },
    userIp,
  );
}

/** Who a login provider vouches for */
export interface ProviderUser {
  email: string;
  emailVerified: boolean;
  name?: string;
  /** Kept on the user: which provider, and its ID for them if any */
  link: Pick<UserRecord, "authProvider" | "workosUserId">;
  logoutUrl?: string;
}

/** Log in the user with this email, creating them if new */
export async function emailLogin(
  config: ServerConfig,
  login: ProviderUser,
  userIp?: string,
): Promise<Result<LoginAnswer, { status: number; message: string }>> {
  // Linking by email trusts that the provider's user owns it
  if (login.emailVerified !== true) {
    return err({ status: 403, message: unverifiedEmailMessage });
  }
  const stores = config.stores;
  const userResult = await localAccountByEmail(stores, login.email);
  if (!userResult.success) {
    return err({ status: 500, message: userResult.error.message });
  }

  let user: UserRecord;
  let needsOnboarding = false;

  if (userResult.value != null) {
    // Existing user — link the provider
    user = userResult.value;
    const linkResult = await stores.users.update({
      id: user.id,
      ...login.link,
    });
    if (!linkResult.success) {
      return err({ status: 500, message: linkResult.error.message });
    }
    Object.assign(user, login.link);

    needsOnboarding = !isProfileComplete(user);
  } else {
    const created = await createUser(stores, {
      email: login.email,
      emailVerified: true,
      ...login.link,
      name: login.name,
    });
    if (!created.success) {
      const taken = created.error.message === emailTakenMessage;
      return err({ status: taken ? 409 : 500, message: created.error.message });
    }
    user = created.value;
    needsOnboarding = true;
  }

  // Run login side effects (email contact, notification) if user has handle+name
  if (isProfileComplete(user)) {
    await handleUserLoginSideEffects(config.email, user);
    user.emailVerified = true;
    const updateResult = await stores.users.update(user);
    if (!updateResult.success) {
      return err({ status: 500, message: updateResult.error.message });
    }
  }

  const token = await dashboardToken(config, user.id, userIp);
  if (!token.success) return err({ status: 500, message: token.error.message });
  return ok({
    token: token.value,
    needsOnboarding,
    apiUrl: config.publicUrl?.(),
    logoutUrl: login.logoutUrl,
  });
}

/** The WorkOS user of a callback's code, once its state checks out */
export async function callbackUser(
  config: ServerConfig,
  body: Record<string, unknown>,
): Promise<Result<WorkOSUser, { status: number; message: string }>> {
  const login = callbackLogin(body);
  if (!login.success) return login;
  const { code } = login.value;

  let workosUser: WorkOSUser;
  try {
    const workos = getWorkOS(config);
    const result = await workos.userManagement.authenticateWithCode({
      code,
      clientId: config.workos!.clientId,
    });
    // Straight from WorkOS: read, not verified
    const sid = (jwt.decode(result.accessToken) as jwt.JwtPayload | null)
      ?.sid as unknown;
    workosUser = {
      ...result.user,
      logoutUrl:
        typeof sid === "string" && sid !== ""
          ? workos.userManagement.getLogoutUrl({
              sessionId: sid,
              returnTo: new URL("/", config.workos!.redirectUri).href,
            })
          : undefined,
    };
  } catch (e) {
    debugAuth("WorkOS callback error:", e);
    return err({ status: 401, message: "Authentication failed" });
  }

  debugAuth("WorkOS user authenticated:", workosUser.email);
  if (!workosUser.emailVerified) {
    return err({ status: 403, message: unverifiedEmailMessage });
  }
  return ok(workosUser);
}

/** POST /auth/callback — exchange WorkOS authorization code for a dashboard login */
export const handleCallback = function (config: ServerConfig) {
  return async (req: Request, res: Response) => {
    const workosUser = await callbackUser(
      config,
      req.body as Record<string, unknown>,
    );
    if (!workosUser.success) {
      res
        .status(workosUser.error.status)
        .json({ message: workosUser.error.message });
      return;
    }
    const answer = await workosLogin(config, workosUser.value, req.ip);
    if (!answer.success) {
      res.status(answer.error.status).json({ message: answer.error.message });
      return;
    }
    res.json(answer.value);
  };
};

const completeProfileSchema = Joi.object({
  handle: handleValidation.required(),
  name: Joi.string().min(1).required(),
});

/** POST /auth/complete-profile — set handle/name for new users (requires auth) */
export const completeProfile = createRestHandler(
  { schema: completeProfileSchema },
  async ({ value, userId, stores, email, config, res }) => {
    const userResult = await stores.users.account(userId);
    if (!userResult.success) {
      res.status(500).json({ message: userResult.error.message });
      return;
    }
    if (userResult.value == null) {
      res.status(404).json({ message: "User not found" });
      return;
    }
    const user = userResult.value;
    if (
      user.handle != null &&
      user.handle !== "" &&
      user.handle !== value.handle
    ) {
      res.status(400).json({ message: "Handle can't be changed" });
      return;
    }

    const claimed = await claimHandle(stores, value.handle, userId, "user");
    if (!claimed.success) {
      res.status(500).json({ message: claimed.error.message });
      return;
    }
    if (!claimed.value) {
      res.status(400).json({ message: "Handle is already taken" });
      return;
    }
    user.handle = value.handle;
    user.name = value.name;

    // Run first-login side effects now that we have handle + name
    await handleUserLoginSideEffects(email, user);
    user.emailVerified = true;
    const updateResult = await stores.users.update(user);
    if (!updateResult.success) {
      res.status(500).json({ message: updateResult.error.message });
      return;
    }
    // Signed up: other servers find them now
    await listUsers(config, [user]);

    res.json({
      user: ownUser(user, config.extensions?.shown),
      apiUrl: config.publicUrl?.(),
    });
  },
);

function secretMatches(expected: string, given: string | undefined): boolean {
  if (given === undefined) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * POST /auth/dev-login — simplified login for dev/mock/test (no WorkOS, no code).
 * With a configured devLoginSecret (test deployments agents use), requires X-Dev-Login-Secret.
 */
/** Why dev login is refused here: off in production without a secret */
export function devLoginRefusal(
  config: ServerConfig,
  req: Request,
): { status: number; message: string } | null {
  if (config.env === envType.prod && config.devLoginSecret === undefined) {
    return { status: 404, message: "Not found" };
  }
  if (
    config.devLoginSecret !== undefined &&
    !secretMatches(config.devLoginSecret, req.get("x-dev-login-secret"))
  ) {
    return { status: 401, message: "Invalid dev login secret" };
  }
  return null;
}

export const devLogin = function (config: ServerConfig) {
  const stores = config.stores;
  return async (req: Request, res: Response) => {
    const refused = devLoginRefusal(config, req);
    if (refused != null) {
      res.status(refused.status).json({ message: refused.message });
      return;
    }

    const schema = Joi.object({
      email: Joi.string().email().required(),
      handle: handleValidation.optional(),
      name: Joi.string().optional(),
    });

    const value = validateBody(schema, req, res);
    if (value === null) return;

    // Get or create user
    let userResult = await localAccountByEmail(stores, value.email);
    if (!userResult.success) {
      res.status(500).json({ message: userResult.error.message });
      return;
    }

    if (userResult.value == null) {
      const created = await createUser(stores, {
        email: value.email,
        emailVerified: true,
        name: value.name,
      });
      if (!created.success) {
        const taken = created.error.message === emailTakenMessage;
        res.status(taken ? 409 : 500).json({ message: created.error.message });
        return;
      }
      userResult = ok(created.value);
    }

    const user = userResult.value;
    if (user == null) {
      res.status(500).json({ message: "Failed to retrieve user" });
      return;
    }

    // Update handle/name if provided and not set
    const missing = missingProfileFields(user);
    /** Signed up now: other servers find them */
    let listed = false;
    if (
      value.handle !== undefined &&
      value.handle !== "" &&
      missing.requiresHandle
    ) {
      const claimed = await claimHandle(stores, value.handle, user.id, "user");
      if (!claimed.success) {
        res.status(500).json({ message: claimed.error.message });
        return;
      }
      if (!claimed.value) {
        res.status(400).json({ message: "Handle is already taken" });
        return;
      }
      user.handle = value.handle;
      listed = true;
    }
    if (value.name !== undefined && value.name !== "" && missing.requiresName) {
      user.name = value.name;
    }

    if (isProfileComplete(user)) {
      await handleUserLoginSideEffects(config.email, user);
    }
    user.emailVerified = true;
    user.lastLogin = new Date().toISOString();
    const updateResult = await stores.users.update(user);
    if (!updateResult.success) {
      res.status(500).json({ message: updateResult.error.message });
      return;
    }
    if (listed) await listUsers(config, [user]);

    const token = await dashboardToken(config, user.id, req.ip);
    if (!token.success) {
      res.status(500).json({ message: token.error.message });
      return;
    }

    res.json({
      token: token.value,
      user: ownUser(user, config.extensions?.shown),
      apiUrl: config.publicUrl?.(),
      ...missingProfileFields(user),
    });
  };
};
