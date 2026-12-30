import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { TarError, tarEntries } from "../utils/tar.ts";

/** `data` in chunks of `n` bytes */
async function* chunked(data: Buffer, n: number) {
  for (let i = 0; i < data.length; i += n) yield data.subarray(i, i + n);
}

async function list(data: Buffer, n = 1000) {
  const got: { name: string; type: string; text?: string }[] = [];
  for await (const e of tarEntries(chunked(data, n))) {
    got.push({
      name: e.name,
      type: e.type,
      ...(e.type === "file" && { text: (await e.read()).toString() }),
    });
  }
  return got;
}

describe("tar archives", () => {
  let dir: string;
  const long = `${"d".repeat(90)}/${"e".repeat(90)}/${"f".repeat(120)}.js`;
  const files: Record<string, string> = {
    "a.txt": "a",
    "empty.txt": "",
    "block.txt": "x".repeat(512),
    "über ☃.txt": "snow",
    [long]: "long",
  };
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tar-"));
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    }
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const tar = (...args: string[]) =>
    execFileSync("tar", ["-cf", "-", ...args, "-C", dir, "."]);

  it.each(["gnu", "pax"])("reads what tar writes (%s)", async (format) => {
    const data = tar(`--format=${format}`);
    for (const chunk of [7, 512, 100_000]) {
      const got = (await list(data, chunk)).filter((e) => e.type === "file");
      expect(
        Object.fromEntries(got.map((e) => [e.name.slice(2), e.text])),
      ).toEqual(files);
    }
  });

  it("skips content nobody asks for", async () => {
    const names: string[] = [];
    for await (const e of tarEntries(chunked(tar(), 100))) names.push(e.name);
    expect(names).toContain("./block.txt");
    expect(names).toContain("./über ☃.txt");
  });

  it("refuses what isn't a tar, or stops early", async () => {
    await expect(list(Buffer.from("hello"))).rejects.toThrow(TarError);
    await expect(list(Buffer.alloc(2048, "x"))).rejects.toThrow(TarError);
    await expect(list(tar().subarray(0, 1300))).rejects.toThrow(TarError);
    await expect(list(Buffer.alloc(0))).rejects.toThrow(TarError);
  });
});
