import { safeTry } from "../utils/safe-try.ts";

describe("safeTry", () => {
  it("returns [null, value] for a resolving promise", async () => {
    const [err, result] = await safeTry(Promise.resolve(42));
    expect(err).toBeNull();
    expect(result).toBe(42);
  });

  it("returns [error, null] for a rejecting promise", async () => {
    const error = new Error("fail");
    const [err, result] = await safeTry(Promise.reject(error));
    expect(err).toBe(error);
    expect(result).toBeNull();
  });

  it("preserves error type", async () => {
    class CustomError extends Error {
      code = 123;
    }
    const error = new CustomError("custom");
    const [err] = await safeTry<string, CustomError>(Promise.reject(error));
    expect(err).toBeInstanceOf(CustomError);
    expect(err!.code).toBe(123);
  });

  it("works with void promises", async () => {
    const [err, result] = await safeTry(Promise.resolve(undefined));
    expect(err).toBeNull();
    expect(result).toBeUndefined();
  });

  it("works with string values", async () => {
    const [err, result] = await safeTry(Promise.resolve("hello"));
    expect(err).toBeNull();
    expect(result).toBe("hello");
  });

  it("works with object values", async () => {
    const obj = { key: "value" };
    const [err, result] = await safeTry(Promise.resolve(obj));
    expect(err).toBeNull();
    expect(result).toBe(obj);
  });

  it("handles non-Error rejections", async () => {
    const [err, result] = await safeTry(Promise.reject("string error"));
    expect(err).toBe("string error");
    expect(result).toBeNull();
  });
});
