/**
 * Mock Express objects and Socket.IO contexts for tests.
 */
import type { Request, Response } from "../../types/express.ts";

/** Mock Express request for REST controller tests. */
export function mockReq(
  user: string,
  params: Record<string, string> = {},
  body: unknown = {},
  query: Record<string, string> = {},
): Request {
  return { user, params, body, query } as unknown as Request;
}

/** Mock Express response that captures status and body. */
export function mockRes(): Response & { statusCode: number; body: unknown } {
  const res = {
    statusCode: 200,
    body: null as unknown,
    headersSent: false,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(data: unknown) {
      res.body = data;
      return res;
    },
    send(data: unknown) {
      res.body = data;
      return res;
    },
  };
  return res as unknown as Response & { statusCode: number; body: unknown };
}

/** Create a Socket.IO-style auth context with userId and appId. */
export function socketCtx(userId: string, appId: string) {
  return { userId, appId };
}
