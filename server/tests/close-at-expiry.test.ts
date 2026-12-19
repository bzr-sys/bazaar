import { vi } from "vitest";

import { closeAtExpiry } from "../server.ts";
import { touchStepMs } from "../oauth2/model.ts";
import type { BazaarSocket } from "../types/index.ts";
import type { SessionStore } from "../bazaar/types.ts";

const idle = 30 * 86_400_000;
const step = touchStepMs(idle);

function fake(extra: Partial<BazaarSocket>) {
  const closed = vi.fn();
  const socket = {
    userId: "u",
    accessTokenExpiresAt: new Date(Date.now() + idle),
    conn: { close: closed },
    on: () => undefined,
    ...extra,
  } as unknown as BazaarSocket;
  const updates: { accessTokenExpiresAt: Date }[] = [];
  const sessions = {
    update: async (doc: { accessTokenExpiresAt: Date }) => {
      updates.push(doc);
      return { success: true, value: undefined };
    },
  } as unknown as SessionStore;
  closeAtExpiry(socket, sessions, idle);
  return { socket, closed, updates };
}

describe("a socket at its login's end", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("an app login stays open, extended once due", async () => {
    const { socket, closed, updates } = fake({ sessionId: "s" });
    vi.advanceTimersByTime(step - 1000);
    expect(updates).toEqual([]);
    vi.advanceTimersByTime(2000);
    expect(updates).toHaveLength(1);
    expect(socket.accessTokenExpiresAt).toEqual(
      updates[0]!.accessTokenExpiresAt,
    );
    // Open past what its login was when it connected
    vi.advanceTimersByTime(2 * idle);
    expect(closed).not.toHaveBeenCalled();
    expect(updates.length).toBeGreaterThan(50);
  });

  it("a tool's app token closes at its end", async () => {
    const { closed, updates } = fake({
      sessionId: "s",
      toolGrantId: "g",
      accessTokenExpiresAt: new Date(Date.now() + 60_000),
    });
    vi.advanceTimersByTime(59_000);
    expect(closed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(closed).toHaveBeenCalled();
    expect(updates).toEqual([]);
  });
});
