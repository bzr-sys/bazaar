import { describe, it, expect, vi } from "vitest";
import {
  arrayMirrorSubscribeListener,
  BazaarError,
  deepEqual,
  ErrorTypes,
  isLimitError,
  isOfflineError,
  objectMirrorSubscribeListener,
} from "../../src/utils/index";

describe("deepEqual", () => {
  it("ignores key order, which Postgres doesn't keep", () => {
    expect(
      deepEqual({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 }),
    ).toBe(true);
  });

  it("tells different values apart", () => {
    expect(deepEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(deepEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(deepEqual({ a: 1, b: undefined }, { a: 1, c: undefined })).toBe(
      false,
    );
    expect(deepEqual([1, 2], [2, 1])).toBe(false);
    expect(deepEqual([], {})).toBe(false);
    expect(deepEqual(null, {})).toBe(false);
    expect(deepEqual(1, "1")).toBe(false);
  });
});

describe("objectMirrorSubscribeListener", () => {
  type Item = { id: string; title?: string; extra?: number };

  it("keeps the caller's object in sync", () => {
    const data: Partial<Item> = {};
    const listener = objectMirrorSubscribeListener<Item>(data);

    listener.onInitial({ id: "a", title: "one", extra: 1 });
    expect(data).toEqual({ id: "a", title: "one", extra: 1 });

    listener.onChange(
      { id: "a", title: "one", extra: 1 },
      { id: "a", title: "two" },
    );
    expect(data).toEqual({ id: "a", title: "two" });

    listener.onDelete({ id: "a", title: "two" });
    expect(data).toEqual({});

    listener.onAdd({ id: "b" });
    expect(data).toEqual({ id: "b" });
  });

  it("passes changes on to the listener", () => {
    const onChange = vi.fn();
    const listener = objectMirrorSubscribeListener<Item>({}, { onChange });
    listener.onChange({ id: "a" }, { id: "a", title: "two" });
    expect(onChange).toHaveBeenCalledWith(
      { id: "a" },
      { id: "a", title: "two" },
    );
  });
});

describe("mirror listeners", () => {
  it("pass a failed restore on to the listener", () => {
    const onError = vi.fn();
    const gone = new Error("gone");
    arrayMirrorSubscribeListener([], { onError }).onError?.(gone);
    objectMirrorSubscribeListener({}, { onError }).onError?.(gone);
    expect(onError).toHaveBeenCalledTimes(2);
  });
});

describe("error checks", () => {
  it("tell limit refusals and offline apart from the rest", () => {
    const of = (type: ErrorTypes) => new BazaarError(type, "x");
    for (const type of [
      ErrorTypes.NoSpace,
      ErrorTypes.RequestLimit,
      ErrorTypes.LimitReached,
    ]) {
      expect(isLimitError(of(type))).toBe(true);
    }
    expect(isLimitError(of(ErrorTypes.NoPermission))).toBe(false);
    expect(isLimitError(new Error("x"))).toBe(false);
    expect(isOfflineError(of(ErrorTypes.Offline))).toBe(true);
    expect(isOfflineError(of(ErrorTypes.Unspecified))).toBe(false);
  });
});
