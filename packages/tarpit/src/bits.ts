const BYTE = 8;

export const numberBits = (value: number, width: number) =>
  value.toString(2).padStart(width, "0");

export const bitsNumber = (bits: string) => Number.parseInt(bits, 2);

export const bytesBits = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => numberBits(byte, BYTE)).join("");

export const bitsBytes = (bits: string) =>
  Uint8Array.from({ length: Math.ceil(bits.length / BYTE) }, (_, index) =>
    bitsNumber(bits.slice(index * BYTE, (index + 1) * BYTE).padEnd(BYTE, "0"))
  );

export const maskBits = (bits: string, mask: string) =>
  Array.from(bits, (bit, index) => (bit === mask[index] ? "0" : "1")).join("");
