/**
 * The exact text rules `0153_stock_ledger.sql` applies to `source_ref` and
 * `reason_code`, reproduced so a command the domain accepts is a command the
 * database accepts.
 *
 *  - `btrim(value)` with no second argument strips ASCII spaces ONLY. A value
 *    wrapped in tabs or newlines is untrimmed to Postgres, and a value wrapped
 *    in non-breaking spaces is NOT — JavaScript's `String.trim()` disagrees on
 *    both counts, so it is not used here.
 *  - `[[:cntrl:]]` in a UTF-8 database matches C0 (U+0000-U+001F), DEL
 *    (U+007F) and C1 (U+0080-U+009F).
 *  - `char_length` counts characters, not UTF-16 code units, so an astral
 *    character costs one, not two.
 *  - `convert_to(..., 'UTF8')` fails on an unpaired surrogate, which would
 *    surface as a raw database error rather than a validation failure, so the
 *    domain rejects one first.
 */

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;

/** True when Postgres's `btrim` would leave the value unchanged. */
export function isBtrimmed(value: string): boolean {
  return !value.startsWith(" ") && !value.endsWith(" ");
}

export function hasControlCharacters(value: string): boolean {
  return CONTROL_CHARACTERS.test(value);
}

/** `char_length`: characters, not UTF-16 code units. */
export function codePointLength(value: string): number {
  return [...value].length;
}

/** An unpaired surrogate cannot be encoded as UTF-8. */
export function hasLoneSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0xd800 || code > 0xdfff) continue;
    const isHigh = code <= 0xdbff;
    const next = value.charCodeAt(index + 1);
    if (!isHigh || Number.isNaN(next) || next < 0xdc00 || next > 0xdfff) return true;
    index += 1;
  }
  return false;
}

/** A trimmed, control-free, encodable value of 1..max characters. */
export function isLedgerText(value: string, max: number): boolean {
  const length = codePointLength(value);
  return length >= 1
    && length <= max
    && isBtrimmed(value)
    && !hasControlCharacters(value)
    && !hasLoneSurrogate(value);
}
