import { format } from "node:util";
import debug from "debug";
import { handleUserLoginSideEffects } from "../controllers/login.ts";
import { createEmailHandler } from "../email/handler.ts";
import { createMockProvider } from "../email/mock.ts";
import type { UserRecord } from "../types/db-records.ts";
import { debugPrefix } from "../utils/names.ts";

const address = "new-user@example.com";
const newUser = () =>
  ({
    id: "u1",
    email: address,
    name: "New",
    handle: "new",
    lastLogin: null,
  }) as unknown as UserRecord;

describe("login email logs", () => {
  const lines: string[] = [];
  const log = debug.log;
  const enabled = debug.disable();
  beforeAll(() => {
    debug.enable(debugPrefix + "email");
    debug.log = (...args: unknown[]) => lines.push(format(...args));
  });
  afterAll(() => {
    debug.log = log;
    debug.enable(enabled);
  });

  it("logs the user ID, not the address, on success and on error", async () => {
    const provider = createMockProvider();
    const addresses = { from: "a@example.test", userFrom: "b@example.test" };
    await handleUserLoginSideEffects(
      createEmailHandler(provider, addresses),
      newUser(),
    );
    provider.createContact = async () => {
      throw new Error("down");
    };
    await handleUserLoginSideEffects(
      createEmailHandler(provider, addresses),
      newUser(),
    );
    expect(lines).toHaveLength(2);
    expect(lines.join("\n")).not.toContain(address);
    expect(lines.join("\n")).toContain("u1");
  });
});
