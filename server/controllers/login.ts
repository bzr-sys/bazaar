import type {
  Request,
  Response,
  ServerConfig,
  UserRecord,
} from "../types/index.ts";
import type { EmailHandler } from "../types/config.ts";

import Joi from "joi";
import jwt from "jsonwebtoken";
import debug from "debug";

import { toErrorString } from "../errors/validation.ts";
import { debugPrefix } from "../utils/names.ts";
import { isHandleFree } from "../utils/handles.ts";
import { isReservedHandle } from "../utils/reserved-handles.ts";
import { usersCreatedTotal } from "../metrics.ts";

const debugEmail = debug(debugPrefix + "email");

/**
 * Generate a JWT auth token
 * Note: exported for integration tests
 */
/** A dashboard login. `tokenVersion`: the user's, see UserRecord */
export function genAuthToken(userId: string, key: string, tokenVersion = 0) {
  return jwt.sign(
    {
      sub: userId,
      ver: tokenVersion,
    },
    key,
    {
      expiresIn: "30d",
      algorithm: "RS256",
    },
  );
}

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
    try {
      const r = await email.createContact(user.email, user.name!, user.handle!);
      debugEmail("Created contact", user.email, "with response", r);
    } catch (e) {
      debugEmail("Error creating contact for", user.email, ":", e);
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
