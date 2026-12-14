import * as Schema from "effect/Schema";

const isUnsafeTextCode = (code: number) =>
  code <= 0x08 ||
  (code >= 0x0b && code <= 0x1f) ||
  (code >= 0x7f && code <= 0x9f) ||
  code === 0x06_1c ||
  code === 0x20_0e ||
  code === 0x20_0f ||
  (code >= 0x20_2a && code <= 0x20_2e) ||
  (code >= 0x20_66 && code <= 0x20_69);

const hasUnsafeTextCharacter = (value: string) => {
  for (const character of value) {
    if (isUnsafeTextCode(character.codePointAt(0) ?? 0)) {
      return true;
    }
  }

  return false;
};

export const PlainText = (maximumLength: number, refusal: string) =>
  Schema.NonEmptyString.check(
    Schema.isMaxLength(maximumLength),
    Schema.makeFilter((value) =>
      hasUnsafeTextCharacter(value) ? refusal : undefined
    )
  );
