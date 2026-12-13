// Generates PWA icons (PNG) with no dependencies: dark rounded square, accent prompt chevron + cursor.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

function crc32(buf) { let c, crc = ~0; for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return ~crc >>> 0; }
function chunk(type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); }
function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; for (let x = 0; x < size; x++) { const [r, g, b, a] = pixel(x / size, y / size); const o = y * (size * 4 + 1) + 1 + x * 4; raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a; } }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const BG = [12, 13, 20], FG = [139, 124, 255], CUR = [79, 209, 197]; // ink, violet, aqua
const distSeg = (px, py, ax, ay, bx, by) => { const dx = bx - ax, dy = by - ay; const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))); return Math.hypot(px - ax - t * dx, py - ay - t * dy); };
function icon({ maskable }) {
  const pad = maskable ? 0 : 0.0, radius = maskable ? 0 : 0.22, scale = maskable ? 0.8 : 1;
  return (u, v) => {
    // rounded-square background (full bleed for maskable)
    const cx = Math.abs(u - 0.5) - (0.5 - radius), cy = Math.abs(v - 0.5) - (0.5 - radius);
    const inside = maskable || (cx <= 0 || cy <= 0 ? true : Math.hypot(cx, cy) <= radius);
    if (!inside) return [0, 0, 0, 0];
    const x = (u - 0.5) / scale + 0.5, y = (v - 0.5) / scale + 0.5; void pad;
    const w = 0.055;
    if (x > 0.55 && x < 0.72 && Math.abs(y - 0.68) < w) return [...CUR, 255];
    const hit = distSeg(x, y, 0.3, 0.33, 0.5, 0.5) < w || distSeg(x, y, 0.5, 0.5, 0.3, 0.67) < w;
    return hit ? [...FG, 255] : [...BG, 255];
  };
}
mkdirSync(new URL('../packages/web/public/', import.meta.url), { recursive: true });
const out = (name, size, opts) => writeFileSync(new URL(`../packages/web/public/${name}`, import.meta.url), png(size, icon(opts)));
out('icon-192.png', 192, {}); out('icon-512.png', 512, {}); out('icon-maskable-512.png', 512, { maskable: true }); out('apple-touch-icon.png', 180, { maskable: true });
writeFileSync(new URL('../packages/web/public/favicon.svg', import.meta.url), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="22" fill="#0c0d14"/><path d="M30 33 50 50 30 67" fill="none" stroke="#8b7cff" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/><rect x="55" y="63" width="17" height="11" rx="3" fill="#4fd1c5"/></svg>`);
console.log('icons written');
