import type {
  Request,
  Response,
  ServerConfig,
  UserRecord,
} from "../types/index.ts";
import type { EmailHandler } from "../types/config.ts";

import Joi from "joi";
import debug from "debug";

import { toErrorString } from "../errors/validation.ts";
import { debugPrefix } from "../utils/names.ts";
import { isHandleFree } from "../utils/handles.ts";
import { isReservedHandle } from "../utils/reserved-handles.ts";
import { usersCreatedTotal } from "../metrics.ts";
import { sessionIdleMs, startDashboardLogin } from "../oauth2/model.ts";
import { envType } from "../utils/names.ts";
import type { Result } from "../types/result.ts";

const debugEmail = debug(debugPrefix + "email");

/** A new dashboard login of `userId`, from `userIp`: its token */
export function dashboardToken(
  config: ServerConfig,
  userId: string,
  userIp?: string,
): Promise<Result<string, { message: string }>> {
  return startDashboardLogin(
    config.stores.sessions,
    userId,
    sessionIdleMs(config.env === envType.prod),
    userIp,
  );
}

/** Ends the dashboard login that sent the request */
export const logout = function (config: ServerConfig) {
  return async (req: Request, res: Response) => {
    const deleted = await config.stores.sessions.delete({
      id: req.sessionId!,
      userId: req.user!,
    });
    if (!deleted.success) {
      res.status(500).json({ message: deleted.error.message });
      return;
    }
    res.status(204).end();
  };
};

export const checkHandle = function (config: ServerConfig) {
  const stores = config.stores;
  return async (req: Request, res: Response) => {
    const schema = Joi.object({
      handle: handleValidation.required(),
    });

    const { error, value } = schema.validate(req.body);
    if (error) {
      res.send({
        valid: false,
        message: toErrorString(error),
      });
      return;
    }

    const isFreeResult = await isHandleFree(stores, value.handle);
    if (!isFreeResult.success) {
      res.status(500).json({ message: isFreeResult.error.message });
      return;
    }
    if (isFreeResult.value) {
      res.send({
        valid: true,
        message: "",
      });
      return;
    }
    res.send({
      valid: false,
      message: "Handle is already taken",
    });
  };
};

/**
 * Shared logic for login side effects: email contact, new user count.
 * Called from the WorkOS callback and dev login.
 */
export async function handleUserLoginSideEffects(
  email: EmailHandler,
  user: UserRecord,
) {
  if (user.lastLogin == null || user.lastLogin === "") {
    // A peer's user has no email here
    if (user.email != null) {
      try {
        await email.createContact(user.email, user.name!, user.handle!);
        debugEmail("Created contact for user", user.id);
      } catch (e) {
        debugEmail("Error creating contact for user", user.id, ":", e);
      }
    }

    usersCreatedTotal.inc();
  }

  user.lastLogin = new Date().toISOString();
}

/**
 * 4–15 letters, digits and underscores, stored lowercase. An underscore sits
 * between letters or digits: not first, not last, not twice in a row.
 */
export const handleValidation = Joi.string()
  .lowercase()
  .min(4)
  .max(15)
  .pattern(/^[a-z0-9]+(_[a-z0-9]+)*$/)
  .custom((value: string, helpers) =>
    isReservedHandle(value) ? helpers.error("handle.reserved") : value,
  )
  .messages({
    "string.pattern.base":
      "Handle can only have letters, digits and single underscores between them",
    "handle.reserved": "This handle is reserved",
  });
