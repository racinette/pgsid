export const MAX_SHARED_INDEX = 2147483647;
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
export function checkedBool(value: boolean): boolean {
    if (typeof value !== 'boolean')
        throw new TypeError('expected a boolean');
    return value;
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
export // How many times a function has answered unknown for a length the engine refused. An evaluation
// that reads it before and after knows whether its unknown is that refusal, which no value it
// returns says.
let engineLengthRefusals = 0;
export function engineLengthRefused(): number {
    return engineLengthRefusals;
}
export // A function's answer where its evaluation met that refusal; anything else it throws is a fault.
function beyondEngineLength<T>(cause: unknown, unknown: T): T {
    if (!(cause instanceof EngineLengthLimit))
        throw cause;
    engineLengthRefusals += 1;
    return unknown;
}
