import { fillBox, paint } from "./canvas.js";
import type { Canvas, Colour } from "./canvas.js";

const glyphs = new Map(
  Object.entries({
    A: "0e11111f111111",
    B: "1e11111e11111e",
    C: "0e11101010110e",
    D: "1e11111111111e",
    E: "1f10101e10101f",
    F: "1f10101e101010",
    G: "0e11101711110f",
    H: "1111111f111111",
    I: "0e04040404040e",
    J: "0702020202120c",
    K: "11121418141211",
    L: "1010101010101f",
    M: "111b1515111111",
    N: "11191513111111",
    O: "0e11111111110e",
    P: "1e11111e101010",
    Q: "0e11111115120d",
    R: "1e11111e141211",
    S: "0f10100e01011e",
    T: "1f040404040404",
    U: "1111111111110e",
    V: "11111111110a04",
    W: "1111111515150a",
    X: "11110a040a1111",
    Y: "11110a04040404",
    Z: "1f01020408101f",
    "0": "0e11131519110e",
    "1": "040c040404040e",
    "2": "0e11010608101f",
    "3": "1f01020601110e",
    "4": "02060a121f0202",
    "5": "1f101e0101110e",
    "6": "0608101e11110e",
    "7": "1f010204080808",
    "8": "0e11110e11110e",
    "9": "0e11110f01020c",
    "-": "0000001f000000",
    "+": "0004041f040400",
    ".": "00000000000c0c",
    ":": "000c0c000c0c00",
    "/": "01020204080810",
    "%": "18190204081303",
    _: "0000000000001f",
  }).map(([letter, rows]) => [
    letter,
    Array.from({ length: 7 }, (_, row) =>
      Number.parseInt(rows.slice(row * 2, row * 2 + 2), 16)
    ),
  ])
);

export const letterWidth = 6;

export const letterHeight = 7;

export const writeText = (
  canvas: Canvas,
  text: string,
  left: number,
  top: number,
  colour: Colour
) => {
  for (const [place, letter] of text.toUpperCase().split("").entries()) {
    for (const [row, bits] of (glyphs.get(letter) ?? []).entries()) {
      for (let column = 0; column < 5; column += 1) {
        if (Math.floor(bits / 2 ** (4 - column)) % 2 === 1) {
          paint(canvas, left + place * letterWidth + column, top + row, colour);
        }
      }
    }
  }
};

export const writeTag = (
  canvas: Canvas,
  text: string,
  left: number,
  top: number,
  colour: Colour,
  paper: Colour
) => {
  const width = text.length * letterWidth + 3;
  const x = Math.max(0, Math.min(canvas.width - width, Math.round(left)));

  const y = Math.max(
    0,
    Math.min(canvas.height - letterHeight - 4, Math.round(top))
  );

  fillBox(canvas, x, y, width, letterHeight + 4, paper, 0.8);
  writeText(canvas, text, x + 2, y + 2, colour);
};
