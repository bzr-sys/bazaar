import { createEmailHandler } from "../email/handler.ts";
import { emailHandlerFromEnv } from "../email/env.ts";
import { createMockProvider } from "../email/mock.ts";
import type { SendEmailOptions } from "../email/types.ts";

const addresses = {
  from: "instance@example.test",
  userFrom: "users@example.test",
};

describe("email handler", () => {
  it("sends the instance's emails from its address, and only to the user", async () => {
    const sent: SendEmailOptions[] = [];
    const provider = createMockProvider();
    provider.sendEmail = async (o) => {
      sent.push(o);
    };
    const email = createEmailHandler(provider, addresses);
    await email.sendBzrEmail("user@example.com", "Hi", "x");
    expect(sent).toEqual([
      expect.objectContaining({
        to: [{ email: "user@example.com" }],
        from: { name: "Bazaar", email: "instance@example.test" },
      }),
    ]);
    expect(email.userFrom).toBe("users@example.test");
    // No status emails to anyone
    expect(Object.keys(email)).not.toContain("sendNotificationEmail");
    expect(Object.keys(email)).not.toContain("sendErrorEmail");
  });
});

describe("email handler from env", () => {
  it("refuses a provider without senders, naming what's missing", () => {
    expect(
      emailHandlerFromEnv({ EMAIL_PROVIDER: "resend", RESEND_KEY: "k" }),
    ).toEqual({
      success: false,
      error:
        "Please specify EMAIL_FROM, USER_EMAIL_FROM (EMAIL_PROVIDER=resend)",
    });
    expect(emailHandlerFromEnv({ EMAIL_FROM: "a@example.test" })).toEqual({
      success: false,
      error: "Please specify BREVO_KEY, USER_EMAIL_FROM (EMAIL_PROVIDER=brevo)",
    });
  });

  it("takes the senders from EMAIL_FROM and USER_EMAIL_FROM", () => {
    const result = emailHandlerFromEnv({
      EMAIL_PROVIDER: "resend",
      RESEND_KEY: "k",
      EMAIL_FROM: "a@example.test",
      USER_EMAIL_FROM: "b@example.test",
    });
    expect(result.success && result.value.userFrom).toBe("b@example.test");
  });

  it("lets the mock run without senders", () => {
    const result = emailHandlerFromEnv({ EMAIL_PROVIDER: "mock" });
    expect(result.success && result.value.userFrom).toBe(
      "notifications@example.test",
    );
  });
});
