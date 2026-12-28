import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const MAX_SIDE = 108;
const QUALITY = 78;

function parseArgValue(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= process.argv.length) return null;
  return process.argv[idx + 1]!;
}

function isValidWebp(buf: Buffer): boolean {
  return (
    buf.length > 50 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  );
}

const iconsDir = parseArgValue("--icons-dir") ?? "public/icons";
const iconMapPath = parseArgValue("--icon-map") ?? "data/icon-map.json";
const itemsPath = parseArgValue("--items") ?? "data/items.json";
const compareDir = parseArgValue("--compare-dir");

const wantedNames = [
  "Divine Orb",
  "Exalted Orb",
  "Chaos Orb",
  "Mirror of Kalandra",
  "Hinekora's Lock",
  "Fracturing Orb",
  "Orb of Annulment",
  "Vaal Orb",
  "Orb of Chance",
  "Orb of Alchemy",
  "Perfect Jeweller's Orb",
  "Gemcutter's Prism",
  "Omen of the Sovereign",
  "Omen of Chaotic Rarity",
  "Lesser Essence of Seeking",
  "Rune of Reach",
  "Ancient Liquid Disgust",
  "Glassblower's Bauble",
  "Armourer's Scrap",
  "Scroll of Wisdom",
];

const pickedFiles: Array<{ file: string; label: string }> = [];
const seenFiles = new Set<string>();
const beforeDir = compareDir ? path.join(compareDir, "before") : null;

if (compareDir && beforeDir) {
  const iconMap = JSON.parse(await readFile(iconMapPath, "utf8")) as Record<string, string>;
  const itemsMeta = JSON.parse(await readFile(itemsPath, "utf8")) as Record<string, { name: string }>;
  for (const want of wantedNames) {
    const entry = Object.entries(iconMap).find(([id]) => itemsMeta[id]?.name === want);
    if (entry && !seenFiles.has(entry[1])) {
      seenFiles.add(entry[1]);
      pickedFiles.push({ file: entry[1], label: want });
    }
  }
  await mkdir(beforeDir, { recursive: true });
  for (const p of pickedFiles) {
    await copyFile(path.join(iconsDir, p.file), path.join(beforeDir, p.file));
  }
}

const files = (await readdir(iconsDir)).filter((f) => f.endsWith(".webp")).sort();
let beforeTotal = 0;
let afterTotal = 0;
let resizedCount = 0;
let invalidCount = 0;
const stats = new Map<string, { bw: number; bh: number; bBytes: number; aw: number; ah: number; aBytes: number }>();

for (const file of files) {
  const fullPath = path.join(iconsDir, file);
  const orig = await readFile(fullPath);
  beforeTotal += orig.length;
  const meta = await sharp(orig).metadata();
  const bw = meta.width ?? 0;
  const bh = meta.height ?? 0;
  const needsResize = Math.max(bw, bh) > MAX_SIDE;

  let pipeline = sharp(orig);
  if (needsResize) {
    pipeline = pipeline.resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true });
    resizedCount++;
  }
  const out = await pipeline.webp({ quality: QUALITY, effort: 6, alphaQuality: 85 }).toBuffer();
  if (!isValidWebp(out)) {
    invalidCount++;
    throw new Error(`Invalid WebP after compress: ${file}`);
  }
  await writeFile(fullPath, out);
  afterTotal += out.length;

  if (seenFiles.has(file)) {
    const am = await sharp(out).metadata();
    stats.set(file, { bw, bh, bBytes: orig.length, aw: am.width ?? 0, ah: am.height ?? 0, aBytes: out.length });
  }
}

console.log(
  `Compressed ${files.length} icons (max ${MAX_SIDE}px, q=${QUALITY}, no enlarge): ${beforeTotal.toLocaleString()} B -> ${afterTotal.toLocaleString()} B (avg ${Math.round(afterTotal / files.length)} B), resized=${resizedCount}, invalid=${invalidCount}`,
);

if (compareDir && beforeDir) {
  const relIcons = path.relative(compareDir, iconsDir).replace(/\\/g, "/");
  const rowsHtml = pickedFiles
    .map(({ file, label }) => {
      const s = stats.get(file)!;
      const origUrl = `before/${file}`;
      const afterUrl = `${relIcons}/${file}`;
      return `<div class="pair">
      <div class="lbl">${label}</div>
      <div class="imgs">
        <div><img src="${origUrl}" /><small>Orig ${s.bw}x${s.bh} · ${(s.bBytes / 1024).toFixed(1)} KB</small></div>
        <div><img src="${afterUrl}" /><small>New ${s.aw}x${s.ah} · ${(s.aBytes / 1024).toFixed(1)} KB</small></div>
      </div>
    </div>`;
    })
    .join("\n");

  const compareHtml = path.join(compareDir, "compare.html");
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;padding:20px;background:#0a0a0a;color:#f2eee6;font:400 13px/1.3 system-ui,sans-serif}
h1{font-size:18px;margin:0 0 14px;color:#e7c98d}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}
.pair{background:#151515;border:1px solid #2c2a27;border-radius:2px;padding:10px}
.lbl{font-size:12px;margin-bottom:8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.imgs{display:grid;grid-template-columns:1fr 1fr;gap:8px;text-align:center}
img{width:76px;height:76px;object-fit:contain;display:block;margin:0 auto 4px;background:#101010;border-radius:2px}
small{font-size:10px;color:#aaa7a1}
</style></head><body><h1>20 Icons: Original vs Compressed (max 108px, WebP q=78, no enlarge)</h1><div class="grid">${rowsHtml}</div></body></html>`;

  await writeFile(compareHtml, html, "utf8");
  console.log("Wrote compare sheet:", compareHtml);
}
