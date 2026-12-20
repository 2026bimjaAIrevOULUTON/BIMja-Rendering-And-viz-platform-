// Draws the BIMja ribbon icons and writes them as .ico files (16 and 32 pixels, plain 32-bit bitmaps that every
// Windows icon reader accepts). The drawings are the SVG strings below: change them here and run
//   node navisworks/src/Ribbon/make-icons.mjs
// It needs Playwright with Chromium (a development tool only; the .ico files are committed). MIT licence, see LICENSE.
import { writeFileSync } from "node:fs"; import { join, dirname } from "node:path"; import { fileURLToPath } from "node:url"; import { createRequire } from "node:module";
const HERE = dirname(fileURLToPath(import.meta.url));
const TILE = "#222932", GLYPH = "#f0b25a"; // the studio's own colours: a dark square with a warm glyph reads on Navisworks' light and dark themes
const tile = (glyph) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="1" y="1" width="30" height="30" rx="6" fill="${TILE}"/><g fill="none" stroke="${GLYPH}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${glyph}</g></svg>`;
export const ICONS = {
  // two links of a chain: Navisworks and the studio connected
  BIMjaConnect: tile(`<path d="M13.5 18.5l5-5"/><path d="M11.5 14.5l-2 2a4.2 4.2 0 0 0 6 6l2-2"/><path d="M20.5 17.5l2-2a4.2 4.2 0 0 0-6-6l-2 2"/>`),
  // a box with an arrow leaving it: export
  BIMjaExport: tile(`<path d="M11 13H8.5v11.5h15V13H21"/><path d="M16 19V6.5"/><path d="M11.5 10.5L16 6l4.5 4.5"/>`),
  // two arrows in a circle: send again, update
  BIMjaSend: tile(`<path d="M24 13a8.5 8.5 0 0 0-15.3-2.5"/><path d="M8 6.5v4.5h4.5"/><path d="M8 19a8.5 8.5 0 0 0 15.3 2.5"/><path d="M24 25.5V21h-4.5"/>`),
  // a folder: the project
  BIMjaProject: tile(`<path d="M6.5 23.5v-14h6.5l2.5 3h10v11z"/><path d="M6.5 15.5h19"/>`),
};

/** One image as a .ico file: ICONDIR, one entry, BITMAPINFOHEADER, BGRA rows bottom-up, then the (empty) 1-bit mask. */
export function ico(size, rgba) {
  const maskRow = Math.ceil(size / 32) * 4, pixels = size * size * 4, mask = maskRow * size, image = 40 + pixels + mask; const b = Buffer.alloc(6 + 16 + image);
  b.writeUInt16LE(0, 0); b.writeUInt16LE(1, 2); b.writeUInt16LE(1, 4);
  b.writeUInt8(size, 6); b.writeUInt8(size, 7); b.writeUInt8(0, 8); b.writeUInt8(0, 9); b.writeUInt16LE(1, 10); b.writeUInt16LE(32, 12); b.writeUInt32LE(image, 14); b.writeUInt32LE(22, 18);
  let o = 22; b.writeUInt32LE(40, o); b.writeInt32LE(size, o + 4); b.writeInt32LE(size * 2, o + 8); b.writeUInt16LE(1, o + 12); b.writeUInt16LE(32, o + 14); b.writeUInt32LE(0, o + 16); b.writeUInt32LE(pixels + mask, o + 20); o += 40;
  for (let y = size - 1; y >= 0; y--) for (let x = 0; x < size; x++) { const i = (y * size + x) * 4; b[o++] = rgba[i + 2]; b[o++] = rgba[i + 1]; b[o++] = rgba[i]; b[o++] = rgba[i + 3]; }
  return b; // the mask stays zero: the alpha channel decides
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { chromium } = createRequire(import.meta.url)("playwright");
  const browser = await chromium.launch(); const page = await browser.newPage();
  for (const [name, svg] of Object.entries(ICONS)) {
    writeFileSync(join(HERE, `${name}.svg`), svg + "\n");
    for (const size of [16, 32]) {
      const rgba = await page.evaluate(async ({ svg, size }) => { const img = new Image(); img.src = "data:image/svg+xml;base64," + btoa(svg); await img.decode();
        const c = document.createElement("canvas"); c.width = c.height = size; const g = c.getContext("2d"); g.drawImage(img, 0, 0, size, size); return [...g.getImageData(0, 0, size, size).data]; }, { svg, size });
      writeFileSync(join(HERE, `${name}_${size}.ico`), ico(size, rgba));
    }
  }
  await browser.close(); console.log(`wrote ${Object.keys(ICONS).length * 2} icons to ${HERE}`);
}
