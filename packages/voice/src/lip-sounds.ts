import { numbers, tables } from "./lip-kit.js";
import { roundEven } from "./lip-level.js";

export type LipSound = readonly [name: string, start: number, end: number];

const words: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries(tables.words)
);

const letters: ReadonlyMap<string, string> = new Map(
  Object.entries(tables.letters)
);

const longVowels: ReadonlyMap<string, readonly string[]> = new Map([
  ["a", ["eh", "ee"]],
  ["i", ["aa", "ee"]],
  ["o", ["oh"]],
  ["u", ["oo"]],
]);

const singleLetter = (word: string, index: number, silent: number) => {
  const letter = word.charAt(index);
  const name = letters.get(letter);

  if (
    name === undefined ||
    index === silent ||
    (letter === "c" && !/[eiy]/u.test(word.charAt(index + 1)))
  ) {
    return [];
  }

  if (
    letter === "e" &&
    index === word.length - 1 &&
    !/[aeiouy]/u.test(word.slice(0, -1))
  ) {
    return ["ee"];
  }

  if (silent === index + 2 || ["ange", "aste"].includes(word.slice(index))) {
    return longVowels.get(letter) ?? [name];
  }

  return [name];
};

type Say = (names: readonly string[], start: number, end: number) => void;

const spell = (word: string, offset: number, say: Say) => {
  const whole = words.get(word);

  if (whole) {
    say(whole, offset, offset + word.length);

    return;
  }

  const silent = /[aeiouy][^aeiouy]+e$/u.test(word) ? word.length - 1 : -1;
  let index = 0;

  while (index < word.length) {
    const at = index;

    const pair = tables.pairs.find(([prefix]) => word.startsWith(prefix, at));

    if (pair) {
      const [prefix, names] = pair;
      say(names, offset + index, offset + index + prefix.length);
      index += prefix.length;
      continue;
    }

    let next = index + 1;

    while (next < word.length && word[next] === word[index]) {
      next += 1;
    }

    say(singleLetter(word, index, silent), offset + index, offset + next);
    index = next;
  }
};

export const sounds = (text: string) => {
  const result: LipSound[] = [];

  const characters = Array.from(text, (character) =>
    character.length === 1 ? character : " "
  );

  const width = 1000 / characters.length;

  const edge = (index: number) =>
    index === characters.length ? 1000 : index * width;

  const say: Say = (names, start, end) => {
    const left = edge(start);
    const right = edge(end);
    const step = (right - left) / names.length;

    for (const [index, name] of names.entries()) {
      if (result.length >= numbers.most_sounds) {
        return;
      }

      const stop =
        index + 1 === names.length ? right : left + (index + 1) * step;

      result.push([name, roundEven(left + index * step), roundEven(stop)]);
    }
  };

  const normalized = characters.join("").toLowerCase().replaceAll("’", "'");

  for (const match of normalized.matchAll(/[a-z]+(?:'[a-z]+)*|\d/gu)) {
    spell(match[0], match.index, say);
  }

  return result;
};
