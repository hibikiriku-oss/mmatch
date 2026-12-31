const VERSION = 5;
const SIZE = 17 + VERSION * 4;
const DATA_CODEWORDS = 108;
const ECC_CODEWORDS = 26;
const MAX_BYTES = 106;

function gfMultiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    if (((y >>> i) & 1) !== 0) z ^= x;
  }
  return z;
}

function reedSolomonDivisor(degree: number): number[] {
  let result = [1];
  let root = 1;
  for (let i = 0; i < degree; i++) {
    const next = new Array(result.length + 1).fill(0);
    for (let j = 0; j < result.length; j++) {
      next[j] ^= result[j];
      next[j + 1] ^= gfMultiply(result[j], root);
    }
    result = next;
    root = gfMultiply(root, 2);
  }
  return result;
}

function reedSolomonRemainder(data: number[], divisor: number[]): number[] {
  const result = new Array(divisor.length - 1).fill(0);
  for (const byte of data) {
    const factor = byte ^ result[0];
    result.shift();
    result.push(0);
    for (let i = 0; i < result.length; i++) result[i] ^= gfMultiply(divisor[i + 1], factor);
  }
  return result;
}

function appendBits(bits: number[], value: number, length: number) {
  for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
}

export function encodeQrCode(value: string): boolean[][] {
  const bytes = Array.from(new TextEncoder().encode(value));
  if (bytes.length > MAX_BYTES) throw new Error("QRコードに格納するURLが長すぎます。");

  const bits: number[] = [];
  appendBits(bits, 0b0100, 4); // byte mode
  appendBits(bits, bytes.length, 8); // versions 1-9 use an 8-bit byte count
  for (const byte of bytes) appendBits(bits, byte, 8);
  const capacity = DATA_CODEWORDS * 8;
  appendBits(bits, 0, Math.min(4, capacity - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    data.push(bits.slice(i, i + 8).reduce((n, bit) => (n << 1) | bit, 0));
  }
  for (let pad = 0; data.length < DATA_CODEWORDS; pad++) data.push(pad % 2 === 0 ? 0xec : 0x11);

  const ecc = reedSolomonRemainder(data, reedSolomonDivisor(ECC_CODEWORDS));
  const codewords = [...data, ...ecc];
  const codeBits = codewords.flatMap((byte) => Array.from({ length: 8 }, (_, i) => (byte >>> (7 - i)) & 1));

  const modules = Array.from({ length: SIZE }, () => new Array<boolean>(SIZE).fill(false));
  const functionModules = Array.from({ length: SIZE }, () => new Array<boolean>(SIZE).fill(false));
  const setFunction = (row: number, col: number, dark: boolean) => {
    if (row < 0 || row >= SIZE || col < 0 || col >= SIZE) return;
    modules[row][col] = dark;
    functionModules[row][col] = true;
  };

  const drawFinder = (centerRow: number, centerCol: number) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const row = centerRow - 3 + dy;
        const col = centerCol - 3 + dx;
        const inside = dy >= 0 && dy <= 6 && dx >= 0 && dx <= 6;
        const dark = inside && (
          dy === 0 || dy === 6 || dx === 0 || dx === 6 ||
          (dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4)
        );
        setFunction(row, col, dark);
      }
    }
  };

  drawFinder(3, 3);
  drawFinder(3, SIZE - 4);
  drawFinder(SIZE - 4, 3);

  // Version 5 has one non-overlapping alignment pattern at (30, 30).
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      setFunction(30 + dy, 30 + dx, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }

  for (let i = 8; i < SIZE - 8; i++) {
    if (!functionModules[6][i]) setFunction(6, i, i % 2 === 0);
    if (!functionModules[i][6]) setFunction(i, 6, i % 2 === 0);
  }

  // Reserve both format-information copies before placing data.
  for (let i = 0; i <= 5; i++) setFunction(8, i, false);
  setFunction(8, 7, false);
  setFunction(8, 8, false);
  setFunction(7, 8, false);
  for (let i = 9; i < 15; i++) setFunction(14 - i, 8, false);
  for (let i = 0; i < 8; i++) setFunction(8, SIZE - 1 - i, false);
  for (let i = 8; i < 15; i++) setFunction(SIZE - 15 + i, 8, false);
  setFunction(SIZE - 8, 8, true); // fixed dark module

  let bitIndex = 0;
  for (let right = SIZE - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < SIZE; vert++) {
      const upward = ((right + 1) & 2) === 0;
      const row = upward ? SIZE - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const col = right - j;
        if (functionModules[row][col]) continue;
        let dark = bitIndex < codeBits.length ? codeBits[bitIndex] === 1 : false;
        bitIndex++;
        if ((row + col) % 2 === 0) dark = !dark; // mask pattern 0
        modules[row][col] = dark;
      }
    }
  }

  // Error-correction level L and mask pattern 0.
  const formatData = (0b01 << 3) | 0;
  let remainder = formatData << 10;
  for (let i = 14; i >= 10; i--) {
    if (((remainder >>> i) & 1) !== 0) remainder ^= 0x537 << (i - 10);
  }
  const formatBits = ((formatData << 10) | remainder) ^ 0x5412;
  const bit = (i: number) => ((formatBits >>> i) & 1) !== 0;

  for (let i = 0; i <= 5; i++) modules[i][8] = bit(i);
  modules[7][8] = bit(6);
  modules[8][8] = bit(7);
  modules[8][7] = bit(8);
  for (let i = 9; i < 15; i++) modules[8][14 - i] = bit(i);
  for (let i = 0; i < 8; i++) modules[8][SIZE - 1 - i] = bit(i);
  for (let i = 8; i < 15; i++) modules[SIZE - 15 + i][8] = bit(i);
  modules[SIZE - 8][8] = true;

  return modules;
}
