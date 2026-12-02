import "dotenv/config";

import { createBrevoProvider } from "../email/brevo.ts";
import { createEmailHandler } from "../email/handler.ts";

const BREVO_KEY = process.env.BREVO_KEY;
/** A sender the Brevo account verified */
const EMAIL_FROM = process.env.EMAIL_FROM;

const canRun =
  BREVO_KEY != null &&
  BREVO_KEY !== "" &&
  EMAIL_FROM != null &&
  EMAIL_FROM !== "";

/**
 * Brevo integration tests using sandbox mode (X-Sib-Sandbox: drop).
 * Sandbox mode validates the API call but does not deliver the email.
 * All recipients use test@bzr.dev as a safety net.
 *
 * Requires BREVO_KEY and EMAIL_FROM env vars to run.
 */
const describeIf = canRun ? describe : describe.skip;

describeIf("Brevo Integration (sandbox mode)", () => {
  const provider = createBrevoProvider(BREVO_KEY!, { sandbox: true });
  const email = createEmailHandler(provider, {
    from: EMAIL_FROM!,
    userFrom: EMAIL_FROM!,
  });

  test("sendBzrEmail succeeds", async () => {
    const result = await email.sendBzrEmail(
      "test@bzr.dev",
      "Integration Test",
      "This is a sandbox test email.",
    );
    expect(result).toBeUndefined();
  });
});

describeIf("Brevo Integration (contacts)", () => {
  // Contacts API may not support sandbox header.
  // createContact with updateEnabled=true is idempotent, so safe to call directly.
  const provider = createBrevoProvider(BREVO_KEY!);
  const email = createEmailHandler(provider, {
    from: EMAIL_FROM!,
    userFrom: EMAIL_FROM!,
  });

  test("createContact succeeds", async () => {
    // createContact returns undefined on success.
    await expect(
      email.createContact("test@bzr.dev", "Test", "User"),
    ).resolves.not.toThrow();
  });
});
