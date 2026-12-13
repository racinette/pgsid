export const MAX_SHARED_INDEX = 2147483647;
export function checkedIndex(value: number): number {
    if (!Number.isInteger(value) || value < 0 || value > MAX_SHARED_INDEX)
        throw new RangeError('index outside shared numeric range');
    return value;
}
export function indexFromI32(value: number, fallback: number): number {
    checkedI32(value);
    checkedIndex(fallback);
    return value < 0 ? fallback : value;
}
export function checkedI32(value: number): number {
    if (!Number.isInteger(value) || value < -2147483648 || value > MAX_SHARED_INDEX)
        throw new RangeError('signed integer outside shared numeric range');
    return value;
}
export function checkedI64(value: bigint): bigint {
    if (typeof value !== 'bigint')
        throw new TypeError('expected a bigint');
    if (value < -9223372036854775808n || value > 9223372036854775807n)
        throw new RangeError('integer outside i64 range');
    return value;
}
export function checkedI64Add(left: bigint, right: bigint): bigint {
    return checkedI64(checkedI64(left) + checkedI64(right));
}
export function checkedI64Subtract(left: bigint, right: bigint): bigint {
    return checkedI64(checkedI64(left) - checkedI64(right));
}
export function checkedI64Multiply(left: bigint, right: bigint): bigint {
    return checkedI64(checkedI64(left) * checkedI64(right));
}
export function checkedI64Divide(left: bigint, right: bigint): bigint {
    checkedI64(left);
    checkedI64(right);
    if (right === 0n)
        throw new RangeError('integer division by zero');
    return checkedI64(left / right);
}
export function checkedI64Remainder(left: bigint, right: bigint): bigint {
    checkedI64(left);
    checkedI64(right);
    if (right === 0n)
        throw new RangeError('integer remainder by zero');
    if (left === -9223372036854775808n && right === -1n)
        throw new RangeError('i64 overflow');
    return left % right;
}
export function checkedBool(value: boolean): boolean {
    if (typeof value !== 'boolean')
        throw new TypeError('expected a boolean');
    return value;
}
export function checkedAdd(left: number, right: number): number {
    checkedIndex(left);
    checkedIndex(right);
    if (right > MAX_SHARED_INDEX - left)
        throw new RangeError('shared numeric overflow');
    return left + right;
}
export function checkedSubtract(left: number, right: number): number {
    checkedIndex(left);
    checkedIndex(right);
    if (right > left)
        throw new RangeError('shared numeric underflow');
    return left - right;
}
export function checkedSignedNegate(value: number): number {
    checkedI32(value);
    if (value === -2147483648)
        throw new RangeError('signed integer overflow');
    return -value;
}
export function checkedSignedAdd(left: number, right: number): number {
    checkedI32(left);
    checkedI32(right);
    const result = left + right;
    if (result < -2147483648 || result > MAX_SHARED_INDEX)
        throw new RangeError('signed integer overflow');
    return result;
}
export function checkedSignedSubtract(left: number, right: number): number {
    checkedI32(left);
    checkedI32(right);
    const result = left - right;
    if (result < -2147483648 || result > MAX_SHARED_INDEX)
        throw new RangeError('signed integer overflow');
    return result;
}
export function checkedSignedMultiply(left: number, right: number): number {
    checkedI32(left);
    checkedI32(right);
    return checkedI32(left * right) || 0;
}
export function checkedSignedDivide(left: number, right: number): number {
    checkedI32(left);
    checkedI32(right);
    if (right === 0)
        throw new RangeError('integer division by zero');
    return checkedI32(Math.trunc(left / right)) || 0;
}
export function checkedSignedRemainder(left: number, right: number): number {
    checkedI32(left);
    checkedI32(right);
    if (right === 0)
        throw new RangeError('integer remainder by zero');
    if (left === -2147483648 && right === -1)
        throw new RangeError('signed integer overflow');
    return left % right || 0;
}
export // One Unicode scalar: a single code unit outside the surrogates, or a high surrogate followed
// by a low one. Checking the code units directly keeps every character of a long scan free of
// allocation.
function checkedChar(value: string): string {
    const first = value.charCodeAt(0);
    if (value.length === 1
        ? first < 0xd800 || first > 0xdfff
        : value.length === 2 &&
            first >= 0xd800 &&
            first <= 0xdbff &&
            value.charCodeAt(1) >= 0xdc00 &&
            value.charCodeAt(1) <= 0xdfff)
        return value;
    throw new RangeError('invalid Unicode scalar');
}
export function characterFromI32(value: number, fallback: string): string {
    checkedI32(value);
    checkedChar(fallback);
    return value < 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)
        ? fallback
        : String.fromCodePoint(value);
}
export function asciiLowercase(value: string): string {
    const codepoint = checkedChar(value).codePointAt(0)!;
    return codepoint >= 65 && codepoint <= 90 ? String.fromCodePoint(codepoint + 32) : value;
}
export // A text value longer than the longest string the engine holds, or with more characters than its
// longest array. The server builds such a value or runs out of memory, so the function that met
// it answers unknown.
class EngineLengthLimit extends Error {
}
export // A string grows only by appending, so the engine's refusal of a length is met here: whatever
// the concatenation of two strings throws is that refusal.
function appendText(text: string, more: string): string {
    try {
        return text + more;
    }
    catch {
        throw new EngineLengthLimit('a text value is longer than the longest string the engine holds');
    }
}
export // A text being built by appending. The pieces appended wait in a list and join into the text a
// block at a time, so a text appended a character at a time holds a string for each block, not
// one for each character.
class TextBuffer {
    text: string;
    pieces: string[] = [];
    constructor(text: string) {
        this.text = text;
    }
}
export const TEXT_BUFFER_BLOCK = 4096;
export function textBuffer(text: string): TextBuffer {
    return new TextBuffer(text);
}
export function bufferAppend(buffer: TextBuffer, more: string): void {
    buffer.pieces.push(more);
    if (buffer.pieces.length >= TEXT_BUFFER_BLOCK)
        joinBuffer(buffer);
}
export function bufferedText(buffer: TextBuffer): string {
    if (buffer.pieces.length > 0)
        joinBuffer(buffer);
    return buffer.text;
}
export function bufferReplace(buffer: TextBuffer, text: string): void {
    buffer.text = text;
    buffer.pieces = [];
}
export // Whatever joining the pieces throws is the engine refusing the length of their text.
function joinBuffer(buffer: TextBuffer): void {
    let joined: string;
    try {
        joined = buffer.pieces.join('');
    }
    catch {
        throw new EngineLengthLimit('a text value is longer than the longest string the engine holds');
    }
    buffer.pieces = [];
    buffer.text = appendText(buffer.text, joined);
}
export // The characters of a text read only by their count and by position: the text itself where each
// character is one code unit, and its code points otherwise. Either holds no string for each
// character, so any text the engine holds can be read. It is plain data, as the values holding it
// are, so it is copied and cloned as they are.
type TextView = {
    readonly text: string;
    readonly points: Uint32Array | null;
    readonly length: number;
};
export function textView(text: string): TextView {
    let pairs = 0;
    for (let at = 0; at < text.length; at++) {
        const unit = text.charCodeAt(at);
        if (unit >= 0xd800 && unit <= 0xdbff)
            pairs++;
    }
    if (pairs === 0)
        return { text, points: null, length: text.length };
    let points: Uint32Array;
    try {
        points = new Uint32Array(text.length - pairs);
    }
    catch {
        throw new EngineLengthLimit('a text value has more characters than the longest array the engine holds');
    }
    for (let at = 0, next = 0; at < text.length; next++) {
        const point = text.codePointAt(at)!;
        points[next] = point;
        at += point > 0xffff ? 2 : 1;
    }
    return { text, points, length: points.length };
}
export function indexView(view: TextView, index: number): string {
    if (!Number.isSafeInteger(index) || index < 0 || index >= view.length)
        throw new RangeError('index out of bounds');
    return view.points === null ? view.text[index]! : String.fromCodePoint(view.points[index]!);
}
export // Characters pushed one at a time and read by their count and by position: their code points in
// a typed array that doubles as it fills, two bytes each until a character beyond the Basic
// Multilingual Plane needs four. No string is held for each character, and it is plain data.
type CharacterVector = {
    points: Uint16Array | Uint32Array;
    length: number;
};
export // Whatever making the typed array throws is the engine refusing its length.
function characterPoints(wide: boolean, capacity: number): Uint16Array | Uint32Array {
    try {
        return wide ? new Uint32Array(capacity) : new Uint16Array(capacity);
    }
    catch {
        throw new EngineLengthLimit('a vector is longer than the longest array the engine holds');
    }
}
export function pushCharacter(values: CharacterVector, value: string): void {
    checkedAdd(values.length, 1);
    const point = checkedChar(value).codePointAt(0)!;
    const wide = point > 0xffff && values.points instanceof Uint16Array;
    if (wide || values.length === values.points.length) {
        const points = characterPoints(wide || values.points instanceof Uint32Array, values.length === values.points.length
            ? Math.max(16, values.length * 2)
            : values.points.length);
        points.set(values.points.subarray(0, values.length));
        values.points = points;
    }
    values.points[values.length++] = point;
}
export function indexVector(values: CharacterVector, index: number): string {
    if (!Number.isSafeInteger(index) || index < 0 || index >= values.length)
        throw new RangeError('index out of bounds');
    return String.fromCodePoint(values.points[index]!);
}
export // Characters read only by their count and by position, held as they were handed over: a view of
// a text, the characters pushed to a vector, or an array.
type Characters = TextView | CharacterVector | readonly string[];
export function characterArray(values: Characters): values is readonly string[] {
    return Array.isArray(values);
}
export function indexCharacters(values: Characters, index: number): string {
    if (characterArray(values))
        return indexChar(values, index);
    return 'text' in values ? indexView(values, index) : indexVector(values, index);
}
export // Characters to push to, taken over where they are already a vector: nothing else holds a vector,
// since every copy of one is a new vector. A view or an array is copied into a new one.
function ownedCharacters(values: Characters): CharacterVector {
    if (characterArray(values)) {
        const vector: CharacterVector = { points: characterPoints(false, values.length), length: 0 };
        for (const value of values)
            pushCharacter(vector, value);
        return vector;
    }
    if (!('text' in values))
        return values;
    const points = characterPoints(values.points !== null, values.length);
    if (values.points !== null)
        points.set(values.points);
    else
        for (let at = 0; at < values.length; at++)
            points[at] = values.text.charCodeAt(at);
    return { points, length: values.length };
}
export // Characters handed over by a caller outside the translation, checked as they are copied: an
// array's elements are each one character, a view is made again from its text, and a vector's
// code points are each a Unicode scalar.
function checkedCharacters(values: Characters): Characters {
    if (characterArray(values) || typeof values !== 'object' || values === null)
        return checkedChars(values as string[]);
    if ('text' in values)
        return textView(checkedString(values.text));
    const length = checkedIndex(values.length);
    if (!(values.points instanceof Uint16Array || values.points instanceof Uint32Array) ||
        length > values.points.length)
        throw new TypeError('expected characters');
    const points = values.points.slice(0, length);
    for (let at = 0; at < length; at++)
        if (points[at]! > 0x10ffff || (points[at]! >= 0xd800 && points[at]! <= 0xdfff))
            throw new RangeError('invalid Unicode scalar');
    return { points, length };
}
export // A vector grows only by pushing, so the engine's refusal of an array's length is met here.
function pushed<T>(values: T[], value: T): void {
    try {
        values.push(value);
    }
    catch {
        throw new EngineLengthLimit('a vector is longer than the longest array the engine holds');
    }
}
export // How many times a function has answered unknown for a length the engine refused. An evaluation
// that reads it before and after knows whether its unknown is that refusal, which no value it
// returns says.
let engineLengthRefusals = 0;
export // A function's answer where its evaluation met that refusal; anything else it throws is a fault.
function beyondEngineLength<T>(cause: unknown, unknown: T): T {
    if (!(cause instanceof EngineLengthLimit))
        throw cause;
    engineLengthRefusals += 1;
    return unknown;
}
export // A string of Unicode scalars: each surrogate is the high half of a pair followed by its low half.
// Reading code units keeps a long text's check free of a string for each character.
function checkedString(value: string): string {
    if (typeof value !== 'string')
        throw new TypeError('expected a string');
    if (value.length > MAX_SHARED_INDEX)
        throw new RangeError('string outside shared numeric range');
    for (let at = 0; at < value.length; at++) {
        const unit = value.charCodeAt(at);
        if (unit < 0xd800 || unit > 0xdfff)
            continue;
        const low = value.charCodeAt(++at);
        if (unit > 0xdbff || !(low >= 0xdc00 && low <= 0xdfff))
            throw new RangeError('invalid Unicode scalar');
    }
    return value;
}
export function checkedChars(value: string[]): string[] {
    if (value.length > MAX_SHARED_INDEX)
        throw new RangeError('vector outside shared numeric range');
    return Array.from(value, checkedChar);
}
export function checkedIndices(value: number[]): number[] {
    if (value.length > MAX_SHARED_INDEX)
        throw new RangeError('vector outside shared numeric range');
    return Array.from(value, checkedIndex);
}
export function checkedStructs<T>(value: T[], copyValue: (entry: T) => T): T[] {
    checkedIndex(value.length);
    return Array.from(value, copyValue);
}
export function checkedIndexIn<T>(values: T[], index: number): number {
    checkedIndex(index);
    if (index >= values.length)
        throw new RangeError('index out of bounds');
    return index;
}
export function indexNumber(values: number[], index: number): number {
    return checkedIndex(values[checkedIndexIn(values, index)]!);
}
export function pushIndex(values: number[], value: number): void {
    checkedAdd(values.length, 1);
    pushed(values, checkedIndex(value));
}
export function indexChar(values: readonly string[], index: number): string {
    if (!Number.isSafeInteger(index) || index < 0 || index >= values.length)
        throw new RangeError('index out of bounds');
    return values[index]!;
}
export function indexStruct<T>(values: T[], index: number, copyValue: (entry: T) => T): T {
    return copyValue(values[checkedIndexIn(values, index)]!);
}
export function pushStruct<T>(values: T[], value: T, copyValue: (entry: T) => T): void {
    checkedAdd(values.length, 1);
    pushed(values, copyValue(value));
}
export function checkedF64(value: number): number {
    if (typeof value !== 'number')
        throw new TypeError('expected an f64');
    return value;
}
export function f64Add(left: number, right: number): number {
    return checkedF64(left) + checkedF64(right);
}
export function f64Multiply(left: number, right: number): number {
    return checkedF64(left) * checkedF64(right);
}
export function f64Divide(left: number, right: number): number {
    return checkedF64(left) / checkedF64(right);
}
export function f64ToI32(value: number): number {
    checkedF64(value);
    if (Number.isNaN(value))
        return 0;
    if (value >= 2147483647)
        return 2147483647;
    if (value <= -2147483648)
        return -2147483648;
    return Math.trunc(value) || 0;
}
export // The kernels' exact base-10000 digit arithmetic on BigInt. Digits are most significant first,
// and results keep the lengths the Rust reference implementation returns.
function kernelDigitsToBigInt(digits: number[]): bigint {
    if (digits.length === 0)
        return 0n;
    const groups = new Array<string>(digits.length);
    for (let index = 0; index < digits.length; index++)
        groups[index] = String(checkedIndex(digits[index]!)).padStart(4, '0');
    return BigInt(groups.join(''));
}
export function kernelDigitsFromBigInt(value: bigint, length: number): number[] {
    if (value === 0n)
        return new Array<number>(length).fill(0);
    return kernelDigitsFromText(value.toString(), length);
}
export function kernelDigitsFromText(text: string, length: number): number[] {
    const digits = new Array<number>(length).fill(0);
    if (text.length > length * 4)
        throw new RangeError('kernel result exceeds its digits');
    const padded = text.padStart(length * 4, '0');
    for (let index = 0; index < length; index++)
        digits[index] = Number(padded.slice(index * 4, index * 4 + 4));
    return digits;
}
export // A short operand is multiplied or divided digit by digit, which costs less than converting a
// long operand to and from BigInt.
const KERNEL_SHORT_DIGITS = 32;
export function kernelShortProduct(long: number[], short: number[]): number[] {
    const product = new Array<number>(long.length + short.length).fill(0);
    for (let row = short.length - 1; row >= 0; row--) {
        const factor = short[row]!;
        if (factor === 0)
            continue;
        let carry = 0;
        for (let column = long.length - 1; column >= 0; column--) {
            const at = row + column + 1;
            const value = product[at]! + factor * long[column]! + carry;
            carry = Math.floor(value / 10000);
            product[at] = value - carry * 10000;
        }
        let at = row;
        while (carry > 0) {
            const value = product[at]! + carry;
            carry = Math.floor(value / 10000);
            product[at] = value - carry * 10000;
            at--;
        }
    }
    return product;
}
export function kernelDigitsProduct(left: number[], right: number[]): number[] {
    if (Math.min(left.length, right.length) <= KERNEL_SHORT_DIGITS)
        return left.length < right.length
            ? kernelShortProduct(right, left)
            : kernelShortProduct(left, right);
    return kernelDigitsFromBigInt(kernelDigitsToBigInt(left) * kernelDigitsToBigInt(right), left.length + right.length);
}
export function kernelDigitsQuotient(dividend: number[], divisor: number[]): number[] {
    let first = 0;
    while (first < divisor.length && divisor[first] === 0)
        first++;
    if (first === divisor.length)
        return new Array<number>(dividend.length).fill(0);
    if (divisor.length - first <= 2) {
        // A divisor below 10^8 keeps every partial remainder within exact double arithmetic.
        let single = 0;
        for (let index = first; index < divisor.length; index++)
            single = single * 10000 + divisor[index]!;
        const quotient = new Array<number>(dividend.length);
        let carry = 0;
        for (let index = 0; index < dividend.length; index++) {
            const value = carry * 10000 + dividend[index]!;
            const digit = Math.floor(value / single);
            quotient[index] = digit;
            carry = value - digit * single;
        }
        return quotient;
    }
    return kernelDigitsFromBigInt(kernelDigitsToBigInt(dividend) / kernelDigitsToBigInt(divisor), dividend.length);
}
