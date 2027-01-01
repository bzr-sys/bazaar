import { readFile } from "node:fs/promises";
import sharp from "sharp";

export interface IconFile {
  fileName: string;
  source: Buffer;
}

/** Icons in the manifest: `src` under the app's base */
export interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose: "any" | "maskable";
}

/** Maskable icons and Apple's keep their content in the middle 80% */
const SAFE_ZONE = 0.8;

/**
 * Every icon an installable app needs, from one source image (SVG, or a
 * square PNG of at least 512×512): 192 and 512 for the manifest, a maskable
 * 512 and Apple's 180 on `background`, and the favicon (the SVG itself, else
 * a 48 PNG)
 */
export async function makeIcons(
  sourcePath: string,
  background: string,
): Promise<{ files: IconFile[]; favicon: string; manifest: ManifestIcon[] }> {
  const source = await readFile(sourcePath);
  const svg = sourcePath.toLowerCase().endsWith(".svg");
  if (!svg) {
    const { width = 0, height = 0 } = await sharp(source).metadata();
    if (width < 512 || height < 512) {
      throw new Error(
        `@bzr/vite: the icon ${sourcePath} is ${width}×${height}; use an SVG or a PNG of at least 512×512`,
      );
    }
  }
  // SVGs rendered big enough for the largest size, then scaled down
  const image = () => sharp(source, svg ? { density: 512 } : {});
  const plain = (size: number) =>
    image()
      .resize(size, size, {
        fit: "contain",
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png()
      .toBuffer();
  const padded = async (size: number) => {
    const inner = Math.round(size * SAFE_ZONE);
    const icon = await plain(inner);
    return sharp({
      create: { width: size, height: size, channels: 4, background },
    })
      .composite([{ input: icon, gravity: "center" }])
      .png()
      .toBuffer();
  };
  const files: IconFile[] = [
    { fileName: "icon-192.png", source: await plain(192) },
    { fileName: "icon-512.png", source: await plain(512) },
    { fileName: "icon-maskable-512.png", source: await padded(512) },
    { fileName: "apple-touch-icon.png", source: await padded(180) },
  ];
  let favicon: string;
  if (svg) {
    favicon = "icon.svg";
    files.push({ fileName: favicon, source });
  } else {
    favicon = "favicon-48.png";
    files.push({ fileName: favicon, source: await plain(48) });
  }
  return {
    files,
    favicon,
    manifest: [
      {
        src: "icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
