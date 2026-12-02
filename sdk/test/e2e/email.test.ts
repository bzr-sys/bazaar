import { describe, it, expect, beforeAll } from "vitest";
import { createTestClient, type TestClient } from "./setup/test-client";

describe("Email API", () => {
  let clientA: TestClient;
  let clientB: TestClient;

  beforeAll(async () => {
    clientA = await createTestClient({ name: "Email Sender" });
    localStorage.clear();
    clientB = await createTestClient({ name: "Email Receiver" });
  }, 30000);

  it("should send an email message", async () => {
    const result = await clientA.bzr.email.sendMessage({
      toUserIds: [clientB.userId],
      subject: "Test Email",
      text: "Hello from e2e tests!",
    });
    expect(result).toBeDefined();
  });

  it("should send a calendar invite", async () => {
    const now = new Date();
    const oneHourLater = new Date(now.getTime() + 60 * 60 * 1000);

    const result = await clientA.bzr.email.sendCalendarInvite({
      userIds: [clientB.userId],
      eventName: "Test Meeting",
      startTs: now,
      endTs: oneHourLater,
      message: "Join our test meeting!",
    });
    expect(result).toBeDefined();
  });
});
