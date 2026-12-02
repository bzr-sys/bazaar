import type { EmailHandler } from "../types/config.ts";
import { err, ok, type Result } from "../types/result.ts";
import { createBrevoProvider } from "./brevo.ts";
import { createResendProvider } from "./resend.ts";
import { createMockProvider, mockEmailAddresses } from "./mock.ts";
import { createEmailHandler } from "./handler.ts";

const set = (value: string | undefined): value is string =>
  value != null && value !== "";

/**
 * The email handler of `EMAIL_PROVIDER` (mock, resend, brevo; default
 * brevo), sending from `EMAIL_FROM` and `USER_EMAIL_FROM`. Errs with what's
 * missing. The mock needs no addresses.
 */
export function emailHandlerFromEnv(
  env: NodeJS.ProcessEnv,
): Result<EmailHandler, string> {
  const provider = env.EMAIL_PROVIDER ?? "brevo";
  if (provider === "mock") {
    return ok(
      createEmailHandler(createMockProvider(), {
        from: set(env.EMAIL_FROM) ? env.EMAIL_FROM : mockEmailAddresses.from,
        userFrom: set(env.USER_EMAIL_FROM)
          ? env.USER_EMAIL_FROM
          : mockEmailAddresses.userFrom,
      }),
    );
  }
  const key = provider === "resend" ? "RESEND_KEY" : "BREVO_KEY";
  const missing = [key, "EMAIL_FROM", "USER_EMAIL_FROM"].filter(
    (name) => !set(env[name]),
  );
  if (missing.length > 0) {
    return err(
      `Please specify ${missing.join(", ")} (EMAIL_PROVIDER=${provider})`,
    );
  }
  const addresses = { from: env.EMAIL_FROM!, userFrom: env.USER_EMAIL_FROM! };
  return ok(
    createEmailHandler(
      provider === "resend"
        ? createResendProvider(env[key]!)
        : createBrevoProvider(env[key]!),
      addresses,
    ),
  );
}
