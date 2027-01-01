import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import { ErrorTypes } from "../../src/utils/index";

type Auth = (send: (auth: { token: string }) => void) => void;

class FakeSocket extends EventEmitter {
  active = true;
  connected = false;
  id = "s1";
  auth: Auth;
  connect = vi.fn();
  close = vi.fn();
  disconnect = vi.fn((): FakeSocket => this);
  emitted: [string, unknown][] = [];
  constructor(opts: { auth: Auth }) {
    super();
    this.auth = opts.auth;
  }
  timeout() {
    return {
      emit: (
        event: string,
        payload: unknown,
        cb: (err: Error | null, r?: unknown) => void,
      ) => {
        this.emitted.push([event, payload]);
        cb(null, { data: {} });
      },
    };
  }
  /** What the socket sends to connect */
  handshake(): Promise<{ token: string }> {
    return new Promise((resolve) => this.auth(resolve));
  }
}

const sockets: FakeSocket[] = [];
vi.mock("socket.io-client", () => ({
  io: (_uri: string, opts: { auth: Auth }) => {
    const socket = new FakeSocket(opts);
    sockets.push(socket);
    return socket;
  },
}));

const { Connection } = await import("../../src/api/connection");
const { ServerTokens } = await import("../../src/auth/server-tokens");

const issuer = "https://home.example";
const node = "https://node.example";

/** The issuer's token endpoint: what it was asked, and what it answers */
function fakeIssuer() {
  const asked: Record<string, unknown>[] = [];
  let n = 0;
  const state = {
    asked,
    answer: (): Response =>
      new Response(
        JSON.stringify({
          access_token: `server-token-${++n}`,
          expires_in: 600,
        }),
        { status: 200 },
      ),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(`${issuer}/api/v1/oauth2/token`);
      asked.push(Object.fromEntries(init.body as URLSearchParams));
      return state.answer();
    }),
  );
  return state;
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.setItem("bazaar_token", "login-token");
  localStorage.setItem("bazaar_api_uri", issuer);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("ServerTokens", () => {
  it("swaps the login token at its issuer for one bound to the server", async () => {
    const { asked } = fakeIssuer();
    const tokens = new ServerTokens();
    const held = await tokens.get(node);
    expect(held.token).toBe("server-token-1");
    expect(held.expiresAt).toBe(Date.now() + 600_000);
    expect(asked).toEqual([
      {
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: "login-token",
        subject_token_type: "urn:ietf:params:oauth:token-type:access_token",
        audience: node,
      },
    ]);
  });

  it("keeps a token until two minutes before it runs out; one swap at a time", async () => {
    const { asked } = fakeIssuer();
    const tokens = new ServerTokens();
    const [a, b] = await Promise.all([tokens.get(node), tokens.get(node)]);
    expect(a).toBe(b);
    vi.advanceTimersByTime(7 * 60_000);
    expect((await tokens.get(node)).token).toBe("server-token-1");
    vi.advanceTimersByTime(60_001);
    expect((await tokens.get(node)).token).toBe("server-token-2");
    expect(asked).toHaveLength(2);
  });

  it("a token of another login is never reused", async () => {
    const { asked } = fakeIssuer();
    const tokens = new ServerTokens();
    await tokens.get(node);
    localStorage.setItem("bazaar_token", "next-users-login");
    expect((await tokens.get(node)).token).toBe("server-token-2");
    expect(asked[1]!.subject_token).toBe("next-users-login");
  });

  it("swaps anew when asked for a fresh one", async () => {
    fakeIssuer();
    const tokens = new ServerTokens();
    await tokens.get(node);
    expect((await tokens.get(node, true)).token).toBe("server-token-2");
  });

  it("the issuer's refusal is the error", async () => {
    const issuerState = fakeIssuer();
    issuerState.answer = () =>
      new Response(
        JSON.stringify({
          error: {
            message: "Invalid grant: subject token is unknown or expired",
          },
        }),
        { status: 401 },
      );
    const error = await new ServerTokens().get(node).catch((e: unknown) => e);
    expect(error).toMatchObject({
      type: ErrorTypes.NoPermission,
      message: "Invalid grant: subject token is unknown or expired",
    });
  });
});

describe("a connection to another server", () => {
  function setup() {
    const onConnectError = vi.fn(async () => {});
    const tokens = new ServerTokens();
    const connection = new Connection(
      () => node,
      async () => {},
      onConnectError,
      undefined,
      (fresh) => tokens.get(node, fresh),
    );
    connection.connect();
    return { connection, onConnectError, socket: sockets.at(-1)! };
  }

  it("connects with a server token, never the login token", async () => {
    fakeIssuer();
    const { socket } = setup();
    expect(await socket.handshake()).toEqual({ token: "server-token-1" });
  });

  it("sends the server a new token before the old one runs out", async () => {
    const { asked } = fakeIssuer();
    const { socket } = setup();
    await socket.handshake();
    socket.connected = true;
    await vi.advanceTimersByTimeAsync(8 * 60_000 - 1000);
    expect(socket.emitted).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(socket.emitted).toEqual([
      ["v1:serverToken:renew", { token: "server-token-2" }],
    ]);
    // And again, from the new one's expiry
    await vi.advanceTimersByTimeAsync(8 * 60_000);
    expect(socket.emitted.at(-1)).toEqual([
      "v1:serverToken:renew",
      { token: "server-token-3" },
    ]);
    expect(asked).toHaveLength(3);
  });

  it("a reconnect asks for a new token once the old one runs out", async () => {
    fakeIssuer();
    const { socket } = setup();
    await socket.handshake();
    // Disconnected meanwhile: no renewal; the next attempt swaps
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(socket.emitted).toEqual([]);
    expect(await socket.handshake()).toEqual({ token: "server-token-2" });
  });

  it("the issuer refusing is reported as the refusal", async () => {
    const issuerState = fakeIssuer();
    issuerState.answer = () =>
      new Response(
        JSON.stringify({ error: { message: "Invalid grant: gone" } }),
        { status: 401 },
      );
    const { socket, onConnectError } = setup();
    expect(await socket.handshake()).toEqual({ token: "" });
    socket.active = false;
    socket.emit("connect_error", new Error("No token provided"));
    await vi.waitFor(() =>
      expect(onConnectError).toHaveBeenCalledExactlyOnceWith(
        "Invalid grant: gone",
        ErrorTypes.NoPermission,
      ),
    );
    expect(socket.connect).not.toHaveBeenCalled();
  });

  it("a server refusing the token held gets a new one, once", async () => {
    const { asked } = fakeIssuer();
    const { socket, onConnectError } = setup();
    expect(await socket.handshake()).toEqual({ token: "server-token-1" });
    socket.active = false;
    // E.g. the issuer restarted with a new key
    socket.emit(
      "connect_error",
      new Error("Invalid token: bad signature or expired"),
    );
    expect(socket.connect).toHaveBeenCalledOnce();
    expect(onConnectError).not.toHaveBeenCalled();
    expect(await socket.handshake()).toEqual({ token: "server-token-2" });
    // Refused again: that's the answer
    socket.emit("connect_error", new Error("Token is for another server"));
    await vi.waitFor(() =>
      expect(onConnectError).toHaveBeenCalledExactlyOnceWith(
        "Token is for another server",
        undefined,
      ),
    );
    expect(socket.connect).toHaveBeenCalledOnce();
    expect(asked).toHaveLength(2);
  });

  it("no network for the swap: it tries again", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const { socket, onConnectError } = setup();
    expect(await socket.handshake()).toEqual({ token: "" });
    socket.active = false;
    socket.emit("connect_error", new Error("No token provided"));
    vi.advanceTimersByTime(5000);
    expect(socket.connect).toHaveBeenCalledOnce();
    expect(onConnectError).not.toHaveBeenCalled();
  });

  it("file calls send the server token too", async () => {
    fakeIssuer();
    const { connection } = setup();
    expect(await connection.token()).toBe("server-token-1");
  });
});

describe("the user's own server", () => {
  it("takes the login token, as before", async () => {
    const connection = new Connection(
      () => issuer,
      async () => {},
      async () => {},
    );
    connection.connect();
    expect(await sockets.at(-1)!.handshake()).toEqual({
      token: "login-token",
    });
  });
});
