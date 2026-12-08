import { deflateSync } from "node:zlib";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const width = 1600, height = 1000, stride = width * 4 + 1;
const raw = Buffer.alloc(stride * height);
const color = (hex) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 255];
function rect(x, y, w, h, hex) { const c = color(hex); for (let row = Math.max(0, y); row < Math.min(height, y + h); row++) for (let col = Math.max(0, x); col < Math.min(width, x + w); col++) { const i = row * stride + 1 + col * 4; raw[i] = c[0]; raw[i+1] = c[1]; raw[i+2] = c[2]; raw[i+3] = 255; } }
rect(0, 0, width, height, "#0d0f16"); rect(70, 55, 1460, 890, "#12151e"); rect(70, 55, 1460, 76, "#1b1f2a");
rect(96, 157, 510, 58, "#202431"); rect(625, 157, 112, 58, "#7567f8"); rect(105, 340, 625, 82, "#29264d");
rect(758, 131, 2, 814, "#343947"); rect(800, 276, 674, 72, "#080a0f"); rect(800, 370, 674, 64, "#7567f8");
for (const y of [526,600,674,748,822]) rect(800, y, 674, 2, "#343947"); rect(800, 850, 116, 38, "#29264d"); rect(930, 850, 78, 38, "#29264d");
for (const [x,y,c] of [[112,93,"#ff6577"],[142,93,"#ffc85c"],[172,93,"#55d6a4"],[133,380,"#55d6a4"],[133,467,"#55d6a4"],[133,615,"#55d6a4"]]) rect(x-8,y-8,16,16,c);
function chunk(type, data) { const t = Buffer.from(type); const body = Buffer.concat([t,data]); let crc = 0xffffffff; for (const byte of body) { crc ^= byte; for (let i=0;i<8;i++) crc = (crc>>>1) ^ (0xedb88320 & -(crc&1)); } const out=Buffer.alloc(data.length+12); out.writeUInt32BE(data.length,0); t.copy(out,4); data.copy(out,8); out.writeUInt32BE((crc^0xffffffff)>>>0,data.length+8); return out; }
const ihdr=Buffer.alloc(13); ihdr.writeUInt32BE(width,0); ihdr.writeUInt32BE(height,4); ihdr[8]=8; ihdr[9]=6;
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk("IHDR",ihdr),chunk("IDAT",deflateSync(raw,{level:9})),chunk("IEND",Buffer.alloc(0))]);
await writeFile(resolve(import.meta.dirname,"../public/assets/screenshot-1.png"),png);
