// Minimal zero-dependency ISO-18004 Byte-mode QR code (Level L, Versions 1..9) SVG renderer.

interface QrVersionSpec {
  readonly ver: number;
  readonly size: number;
  readonly alignment: readonly number[];
  readonly totalDataCodewords: number;
  readonly ecPerBlock: number;
  readonly blocks: number;
}

// Level-L capacities cover up to 230 UTF-8 bytes (Kaspa addresses + kaspatest:/kaspasim: payment URIs).
const QR_SPECS: readonly QrVersionSpec[] = [
  { ver: 1, size: 21, alignment: [], totalDataCodewords: 19, ecPerBlock: 7, blocks: 1 },
  { ver: 2, size: 25, alignment: [6, 18], totalDataCodewords: 34, ecPerBlock: 10, blocks: 1 },
  { ver: 3, size: 29, alignment: [6, 22], totalDataCodewords: 55, ecPerBlock: 15, blocks: 1 },
  { ver: 4, size: 33, alignment: [6, 26], totalDataCodewords: 80, ecPerBlock: 20, blocks: 1 },
  { ver: 5, size: 37, alignment: [6, 30], totalDataCodewords: 108, ecPerBlock: 26, blocks: 1 },
  { ver: 6, size: 41, alignment: [6, 34], totalDataCodewords: 136, ecPerBlock: 18, blocks: 2 },
  { ver: 7, size: 45, alignment: [6, 22, 38], totalDataCodewords: 156, ecPerBlock: 20, blocks: 2 },
  { ver: 8, size: 49, alignment: [6, 24, 42], totalDataCodewords: 194, ecPerBlock: 24, blocks: 2 },
  { ver: 9, size: 53, alignment: [6, 26, 46], totalDataCodewords: 232, ecPerBlock: 30, blocks: 2 }
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[(GF_LOG[a]! + GF_LOG[b]!) % 255]!;
}

function rsGeneratorPoly(ecCount: number): Uint8Array {
  let poly: number[] = [1];
  for (let i = 0; i < ecCount; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = (next[j] ?? 0) ^ poly[j]!;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return Uint8Array.from(poly);
}

function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const work = new Uint8Array(data.length + ecCount);
  work.set(data, 0);
  for (let i = 0; i < data.length; i++) {
    const coef = work[i]!;
    if (coef === 0) continue;
    for (let j = 0; j < gen.length; j++) {
      work[i + j] = (work[i + j] ?? 0) ^ gfMul(gen[j]!, coef);
    }
  }
  return work.slice(data.length);
}

function encodeByteData(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8); // Ver <= 9 uses 8-bit char count
  for (const b of bytes) pushBits(b, 8);
  const capBits = spec.totalDataCodewords * 8;
  const term = Math.min(4, capBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const out = new Uint8Array(spec.totalDataCodewords);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j]!;
    out[i] = b;
  }
  let padIdx = bits.length / 8;
  const pads = [0xec, 0x11];
  for (let k = 0; padIdx < out.length; k++, padIdx++) out[padIdx] = pads[k % 2]!;
  return out;
}

function interleaveBlocks(data: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const dataPerBlock = data.length / spec.blocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = data.slice(b * dataPerBlock, (b + 1) * dataPerBlock);
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeEc(slice, spec.ecPerBlock));
  }
  const out: number[] = [];
  for (let i = 0; i < dataPerBlock; i++) for (const blk of dataBlocks) out.push(blk[i]!);
  for (let i = 0; i < spec.ecPerBlock; i++) for (const ec of ecBlocks) out.push(ec[i]!);
  return Uint8Array.from(out);
}

function createMatrix(size: number): { grid: Uint8Array; fixed: Uint8Array } {
  return { grid: new Uint8Array(size * size), fixed: new Uint8Array(size * size) };
}

function setMod(m: { grid: Uint8Array; fixed: Uint8Array }, size: number, r: number, c: number, dark: boolean, lock = true) {
  const idx = r * size + c;
  m.grid[idx] = dark ? 1 : 0;
  if (lock) m.fixed[idx] = 1;
}

function placeFinder(m: { grid: Uint8Array; fixed: Uint8Array }, size: number, top: number, left: number) {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = top + dr;
      const c = left + dc;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      setMod(m, size, r, c, inBox && (onBorder || inCore));
    }
  }
}

function placeAlignment(m: { grid: Uint8Array; fixed: Uint8Array }, size: number, cr: number, cc: number) {
  if (m.fixed[cr * size + cc]) return;
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
      setMod(m, size, cr + dr, cc + dc, dark);
    }
  }
}

function computeFormatBits(eccLevelBits: number, maskPattern: number): number {
  const data = (eccLevelBits << 3) | maskPattern; // ECC L = 0b01
  let d = data << 10;
  const gen = 0b10100110111;
  for (let i = 14; i >= 10; i--) {
    if ((d >>> i) & 1) d ^= gen << (i - 10);
  }
  return ((data << 10) | d) ^ 0b101010000010010;
}

function writeFormatInfo(m: { grid: Uint8Array; fixed: Uint8Array }, size: number, maskPattern: number) {
  const fmt = computeFormatBits(0b01, maskPattern);
  for (let i = 0; i <= 5; i++) setMod(m, size, 8, i, ((fmt >>> (14 - i)) & 1) === 1);
  setMod(m, size, 8, 7, ((fmt >>> 8) & 1) === 1);
  setMod(m, size, 8, 8, ((fmt >>> 7) & 1) === 1);
  setMod(m, size, 7, 8, ((fmt >>> 6) & 1) === 1);
  for (let i = 9; i <= 14; i++) setMod(m, size, 14 - i, 8, ((fmt >>> (14 - i)) & 1) === 1);

  for (let i = 0; i <= 6; i++) setMod(m, size, size - 1 - i, 8, ((fmt >>> (14 - i)) & 1) === 1);
  setMod(m, size, size - 8, 8, true); // Dark module
  for (let i = 7; i <= 14; i++) setMod(m, size, 8, size - 15 + i, ((fmt >>> (14 - i)) & 1) === 1);
}

function reserveFormatAreas(m: { grid: Uint8Array; fixed: Uint8Array }, size: number) {
  for (let i = 0; i <= 8; i++) {
    m.fixed[8 * size + i] = 1;
    m.fixed[i * size + 8] = 1;
  }
  for (let i = 0; i < 8; i++) {
    m.fixed[8 * size + (size - 1 - i)] = 1;
    m.fixed[(size - 1 - i) * size + 8] = 1;
  }
  m.fixed[(size - 8) * size + 8] = 1;
}

/** Generate a crisp self-contained QR code SVG for `text` (returns empty fallback SVG if > 230 bytes). */
export function renderQrSvg(text: string, label = "Kaspa QR"): string {
  const bytes = new TextEncoder().encode(text);
  const spec = QR_SPECS.find((s) => bytes.length <= s.totalDataCodewords - 2);
  if (!spec) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40" aria-label="${label}"><text x="6" y="24" fill="#9bd" font-size="11">QR size (${bytes.length}B) - copy payload</text></svg>`;
  }

  const stream = interleaveBlocks(encodeByteData(bytes, spec), spec);
  const { size } = spec;
  const m = createMatrix(size);

  placeFinder(m, size, 0, 0);
  placeFinder(m, size, 0, size - 7);
  placeFinder(m, size, size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setMod(m, size, 6, i, i % 2 === 0);
    setMod(m, size, i, 6, i % 2 === 0);
  }
  for (const r of spec.alignment) {
    for (const c of spec.alignment) placeAlignment(m, size, r, c);
  }
  reserveFormatAreas(m, size);

  // Place data bits with mask pattern 0 ((r + c) % 2 === 0)
  const totalBits = stream.length * 8;
  let bitIdx = 0;
  let up = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = up ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = right - dc;
        if (m.fixed[r * size + c]) continue;
        const rawBit = bitIdx < totalBits ? ((stream[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1) : 0;
        bitIdx++;
        const masked = rawBit ^ ((r + c) % 2 === 0 ? 1 : 0);
        setMod(m, size, r, c, masked === 1, false);
      }
    }
    up = !up;
  }

  writeFormatInfo(m, size, 0);

  const quiet = 3;
  const viewSize = size + quiet * 2;
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" shape-rendering="crispEdges" role="img" aria-label="${label}">`,
    `<rect width="${viewSize}" height="${viewSize}" fill="#ffffff" rx="2"/>`,
    `<path fill="#071014" d="`
  ];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (m.grid[r * size + c]) {
        parts.push(`M${c + quiet} ${r + quiet}h1v1h-1z`);
      }
    }
  }
  parts.push(`"/></svg>`);
  return parts.join("");
}
