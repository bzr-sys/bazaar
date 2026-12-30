/**
 * Reads a tar archive as it streams in (ustar, with the pax and GNU long
 * names that GNU tar and bsdtar write): enough for an uploaded site, and
 * nothing is written to disk. Everything in it is a stranger's.
 */

/** The archive is damaged, or not one */
export class TarError extends Error {}

export interface TarEntry {
  /** As the archive has it: not checked, may be absolute or have `..` */
  name: string;
  /** `other`: links, devices, sparse files */
  type: "file" | "directory" | "other";
  size: number;
  /** Its content, in memory. Skipped when not asked for before the next entry */
  read: () => Promise<Buffer>;
}

const BLOCK = 512;
/** Longest long-name header */
const MAX_HEADER_BYTES = 64 * 1024;

const cut = (b: Buffer) => {
  const end = b.indexOf(0);
  return (end < 0 ? b : b.subarray(0, end)).toString("utf8");
};

function octal(b: Buffer): number {
  const s = b
    .toString("latin1")
    .replace(/[\0 ]+$/, "")
    .trimStart();
  // Also refuses the binary form, for sizes of 8 GB and more
  if (!/^[0-7]*$/.test(s)) throw new TarError("Not a tar archive");
  return s === "" ? 0 : parseInt(s, 8);
}

function checksumOk(h: Buffer): boolean {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : h[i]!;
  return sum === octal(h.subarray(148, 156));
}

/** The records of a pax header: `<length> <key>=<value>\n`, length in bytes */
function paxRecords(data: Buffer): Map<string, string> {
  const records = new Map<string, string>();
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(32, at);
    const length = Number(data.subarray(at, space).toString("latin1"));
    const eq = data.indexOf(61, space);
    const end = at + length;
    if (
      space < 0 ||
      !Number.isInteger(length) ||
      eq < 0 ||
      end > data.length ||
      eq >= end
    ) {
      throw new TarError("Damaged tar archive");
    }
    records.set(
      data.subarray(space + 1, eq).toString("utf8"),
      data.subarray(eq + 1, end - 1).toString("utf8"),
    );
    at = end;
  }
  return records;
}

/** Takes exact numbers of bytes from a stream of chunks */
function byteReader(source: AsyncIterable<Buffer>) {
  const chunks = source[Symbol.asyncIterator]();
  let rest: Buffer = Buffer.alloc(0);
  /** The next `n` bytes, piece by piece */
  async function* pieces(n: number): AsyncGenerator<Buffer> {
    while (n > 0) {
      if (rest.length === 0) {
        const next = await chunks.next();
        if (next.done === true) throw new TarError("Damaged tar archive");
        rest = next.value;
        continue;
      }
      const piece = rest.subarray(0, n);
      rest = rest.subarray(piece.length);
      n -= piece.length;
      yield piece;
    }
  }
  return {
    async take(n: number): Promise<Buffer> {
      const got: Buffer[] = [];
      for await (const p of pieces(n)) got.push(p);
      return Buffer.concat(got);
    },
    async skip(n: number): Promise<void> {
      for await (const _ of pieces(n));
    },
    /** To the end of the stream, which so shows its errors (gzip's checksum) */
    async drain(): Promise<void> {
      rest = Buffer.alloc(0);
      while ((await chunks.next()).done !== true);
    },
  };
}

/** The archive's entries, in order. Throws TarError, or the source's error */
export async function* tarEntries(
  source: AsyncIterable<Buffer>,
): AsyncGenerator<TarEntry> {
  const bytes = byteReader(source);
  let longName: string | undefined;
  let pax: Map<string, string> | undefined;
  for (;;) {
    const h = await bytes.take(BLOCK);
    // Zeros end the archive
    if (h.every((b) => b === 0)) {
      await bytes.drain();
      return;
    }
    if (!checksumOk(h)) throw new TarError("Not a tar archive");
    const flag = String.fromCharCode(h[156]!);
    let size = octal(h.subarray(124, 136));
    const padding = (n: number) => (BLOCK - (n % BLOCK)) % BLOCK;

    // Headers about the next entry (`g`: about all, nothing we use)
    if ("xgLK".includes(flag)) {
      if (size > MAX_HEADER_BYTES) throw new TarError("Damaged tar archive");
      const data = await bytes.take(size);
      await bytes.skip(padding(size));
      if (flag === "x") pax = paxRecords(data);
      if (flag === "L") longName = cut(data);
      continue;
    }

    const paxSize = pax?.get("size");
    if (paxSize != null) {
      size = Number(paxSize);
      if (!Number.isSafeInteger(size) || size < 0) {
        throw new TarError("Damaged tar archive");
      }
    }
    // GNU's own format has other fields where ustar has the prefix
    const ustar = h.subarray(257, 263).toString("latin1") === "ustar\0";
    const prefix = ustar ? cut(h.subarray(345, 500)) : "";
    const short = cut(h.subarray(0, 100));
    const name =
      pax?.get("path") ??
      longName ??
      (prefix === "" ? short : `${prefix}/${short}`);
    const sparse = [...(pax?.keys() ?? [])].some((k) =>
      k.startsWith("GNU.sparse"),
    );
    const plain = flag === "0" || flag === "\0" || flag === "7";
    pax = undefined;
    longName = undefined;

    let left = true;
    yield {
      name,
      type:
        flag === "5" || (plain && name.endsWith("/"))
          ? "directory"
          : plain && !sparse
            ? "file"
            : "other",
      size,
      async read() {
        left = false;
        const data = await bytes.take(size);
        await bytes.skip(padding(size));
        return data;
      },
    };
    if (left) await bytes.skip(size + padding(size));
  }
}
