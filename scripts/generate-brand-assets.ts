import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import sharp from "sharp";
import { KINLUME_SYMBOL_PATHS } from "../src/components/nexus/brand-symbol";

const root = fileURLToPath(new URL("..", import.meta.url));
const publicFile = (name: string) => path.join(root, "public", name);

async function main(): Promise<void> {
  // Raster exports are derived only from the reviewed, repo-owned SVGs.
  const names = ["icon.svg", "icon-maskable.svg", "logo.svg", "kinlume-social.svg"];
  const sources = await Promise.all(names.map(async (name) => {
    const svg = await readFile(publicFile(name), "utf8");
    for (const geometry of Object.values(KINLUME_SYMBOL_PATHS)) {
      if (!svg.includes(`d="${geometry}"`)) throw new Error(`Brand geometry differs in ${name}.`);
    }
    return svg;
  }));
  const maskable = sources[1]!;
  const icon = maskable.replace('translate(16 16)', 'translate(8 8) scale(1.5)');
  await Promise.all([
    ...([192, 512] as const).map((size) => sharp(Buffer.from(icon), { density: 576 })
      .resize(size, size).png().toFile(publicFile(`icon-${size}.png`))),
    sharp(Buffer.from(maskable), { density: 576 }).resize(512, 512).png().toFile(publicFile("icon-maskable-512.png")),
    sharp(Buffer.from(icon), { density: 576 }).resize(180, 180).png().toFile(publicFile("apple-touch-icon.png")),
    sharp(Buffer.from(sources[3]!)).resize(1200, 630).png().toFile(publicFile("kinlume-social.png")),
  ]);
  console.info("Kinlume app icons, Apple touch icon, and social preview generated from shared SVG geometry.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Kinlume brand assets could not be generated.");
  process.exitCode = 1;
});
