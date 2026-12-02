import express from "express";
import request from "supertest";
import { errorHandler } from "../middleware/error.ts";
import { errorsTotal } from "../metrics.ts";
import { counted } from "./helpers/metrics.ts";

describe("error handler middleware", () => {
  function createApp() {
    const app = express();
    app.get("/throw", () => {
      throw new Error("Something broke");
    });
    app.get("/throw-sensitive", () => {
      throw new Error("password=secret123 at /etc/shadow");
    });
    app.use(errorHandler());
    return app;
  }

  // First: the count starts at 0 before any error
  it("counts it in bazaar_errors_total{source=http}, from 0", async () => {
    expect(await counted(errorsTotal, { source: "http" })).toBe(0);
    await request(createApp()).get("/throw");
    expect(await counted(errorsTotal, { source: "http" })).toBe(1);
  });

  it("returns 500 with generic message", async () => {
    const app = createApp();
    const res = await request(app).get("/throw");
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: "Something unexpected happened" });
  });

  it("does not leak error details to client", async () => {
    const app = createApp();
    const res = await request(app).get("/throw-sensitive");
    expect(res.status).toBe(500);
    expect(res.body.message).toBe("Something unexpected happened");
    expect(JSON.stringify(res.body)).not.toContain("password");
    expect(JSON.stringify(res.body)).not.toContain("secret123");
  });
});

describe("errors the client caused", () => {
  function createApp() {
    const app = express();
    app.use(express.json());
    app.post("/echo", (req, res) => {
      res.send(req.body);
    });
    app.get("/items/:id", (_req, res) => {
      res.end();
    });
    app.use(errorHandler());
    return { app };
  }
  const errors = () => counted(errorsTotal, { source: "http" });

  it("malformed JSON is 400 and counts no error", async () => {
    const { app } = createApp();
    const before = await errors();
    const res = await request(app)
      .post("/echo")
      .set("Content-Type", "application/json")
      .send("{not json");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: "Invalid request" });
    expect(await errors()).toBe(before);
  });

  it("a body that's too large is 413 and counts no error", async () => {
    const { app } = createApp();
    const before = await errors();
    const res = await request(app)
      .post("/echo")
      .send({ x: "x".repeat(200 * 1024) });
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ message: "The request is too large" });
    expect(await errors()).toBe(before);
  });

  it("a malformed URL is 400 and counts no error", async () => {
    const { app } = createApp();
    const before = await errors();
    const res = await request(app).get("/items/%E0%A4%A");
    expect(res.status).toBe(400);
    expect(await errors()).toBe(before);
  });
});
