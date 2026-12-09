/*
 * PostgreSQL Database Management System
 * (also known as Postgres, formerly known as Postgres95)
 *
 * Portions Copyright (c) 1996-2026, PostgreSQL Global Development Group
 *
 * Portions Copyright (c) 1994, The Regents of the University of California
 *
 * Permission to use, copy, modify, and distribute this software and its
 * documentation for any purpose, without fee, and without a written agreement
 * is hereby granted, provided that the above copyright notice and this
 * paragraph and the following two paragraphs appear in all copies.
 *
 * IN NO EVENT SHALL THE UNIVERSITY OF CALIFORNIA BE LIABLE TO ANY PARTY FOR
 * DIRECT, INDIRECT, SPECIAL, INCIDENTAL, OR CONSEQUENTIAL DAMAGES, INCLUDING
 * LOST PROFITS, ARISING OUT OF THE USE OF THIS SOFTWARE AND ITS
 * DOCUMENTATION, EVEN IF THE UNIVERSITY OF CALIFORNIA HAS BEEN ADVISED OF THE
 * POSSIBILITY OF SUCH DAMAGE.
 *
 * THE UNIVERSITY OF CALIFORNIA SPECIFICALLY DISCLAIMS ANY WARRANTIES,
 * INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY
 * AND FITNESS FOR A PARTICULAR PURPOSE.  THE SOFTWARE PROVIDED HEREUNDER IS
 * ON AN "AS IS" BASIS, AND THE UNIVERSITY OF CALIFORNIA HAS NO OBLIGATIONS TO
 * PROVIDE MAINTENANCE, SUPPORT, UPDATES, ENHANCEMENTS, OR MODIFICATIONS.
 */
import * as langruntime from "../langruntime/runtime.js";
export type Int2Value = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: number;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function equalInt2Value(left: Int2Value, right: Int2Value): boolean {
    if (left.kind !== right.kind)
        return false;
    if (left.kind === "Value" && right.kind === "Value")
        return left.value === right.value;
    if (left.kind === "Error" && right.kind === "Error")
        return equalSqlError(left.value, right.value);
    return true;
}
export function makeInt2Value(value: number): Int2Value {
    value = langruntime.checkedI32(value);
    const unresolvedFlavor: number = 0;
    if (value < langruntime.checkedSignedNegate(32768) || value > 32767) {
        return int2Unresolved(unresolvedFlavor);
    }
    return { kind: "Value", value: value };
}
export type Int4Value = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: number;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function equalInt4Value(left: Int4Value, right: Int4Value): boolean {
    if (left.kind !== right.kind)
        return false;
    if (left.kind === "Value" && right.kind === "Value")
        return left.value === right.value;
    if (left.kind === "Error" && right.kind === "Error")
        return equalSqlError(left.value, right.value);
    return true;
}
export type Int8Value = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: bigint;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function equalInt8Value(left: Int8Value, right: Int8Value): boolean {
    if (left.kind !== right.kind)
        return false;
    if (left.kind === "Value" && right.kind === "Value")
        return left.value === right.value;
    if (left.kind === "Error" && right.kind === "Error")
        return equalSqlError(left.value, right.value);
    return true;
}
const timestampFieldOverflow = 3452552;
function timestampMicrosecondsValid(value: bigint): boolean {
    value = langruntime.checkedI64(value);
    return value === -9223372036854775808n || value === 9223372036854775807n || (value >= -211813488000000000n && value < 9223371331200000000n);
}
export type TimestampValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: bigint;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function makeTimestampValue(value: bigint): TimestampValue {
    value = langruntime.checkedI64(value);
    if (timestampMicrosecondsValid(value) === false) {
        return { kind: "Error", value: makeSqlErrorMessage(timestampFieldOverflow, "timestamp out of range") };
    }
    return { kind: "Value", value: value };
}
export function makeStoredTimestampValue(value: bigint): TimestampValue {
    value = langruntime.checkedI64(value);
    if (value >= -211814092800000000n && value <= 9223371331200000000n) {
        return { kind: "Value", value: value };
    }
    return makeTimestampValue(value);
}
export type TimestamptzValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: bigint;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function timestamptzUnknown(): TimestamptzValue {
    return { kind: "Unknown" };
}
export function timestamptzNull(): TimestamptzValue {
    return { kind: "Null" };
}
export function makeTimestamptzValue(value: bigint): TimestamptzValue {
    value = langruntime.checkedI64(value);
    if (timestampMicrosecondsValid(value) === false) {
        return { kind: "Error", value: makeSqlErrorMessage(timestampFieldOverflow, "timestamp out of range") };
    }
    return { kind: "Value", value: value };
}
export function makeStoredTimestamptzValue(value: bigint): TimestamptzValue {
    value = langruntime.checkedI64(value);
    if (value === 9223371331200000000n) {
        return { kind: "Value", value: value };
    }
    return makeTimestamptzValue(value);
}
export interface EnumPayload {
    readonly ordinal: number;
    readonly labelOid: bigint;
}
export type EnumValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: EnumPayload;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function enumUnknown(): EnumValue {
    return { kind: "Unknown" };
}
export function enumNull(): EnumValue {
    return { kind: "Null" };
}
export function makeEnumValue(value: number): EnumValue {
    value = langruntime.checkedI32(value);
    return { kind: "Value", value: { ordinal: value, labelOid: 0n } };
}
export type DateValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: number;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function makeDateValue(value: number): DateValue {
    value = langruntime.checkedI32(value);
    if (!(value === langruntime.checkedSignedSubtract(langruntime.checkedSignedNegate(2147483647), 1)) && !(value === 2147483647)) {
        if (value < langruntime.checkedSignedNegate(2451545) || value >= 2145031949) {
            return { kind: "Error", value: makeSqlErrorMessage(dateFieldOverflow, "date out of range") };
        }
    }
    return { kind: "Value", value: value };
}
export function makeStoredDateValue(value: number): DateValue {
    value = langruntime.checkedI32(value);
    if (value >= langruntime.checkedSignedNegate(2451552) && value < langruntime.checkedSignedNegate(2451545)) {
        return { kind: "Value", value: value };
    }
    return makeDateValue(value);
}
export type TextValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: string;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
} | {
    readonly kind: "NonNull";
};
export function equalTextValue(left: TextValue, right: TextValue): boolean {
    if (left.kind !== right.kind)
        return false;
    if (left.kind === "Value" && right.kind === "Value")
        return left.value === right.value;
    if (left.kind === "Error" && right.kind === "Error")
        return equalSqlError(left.value, right.value);
    return true;
}
export interface XmlKnowledge {
    readonly document: BoolValue;
    readonly content: BoolValue;
}
export type XmlValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: string;
} | {
    readonly kind: "RenderedText";
    readonly value: string;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
} | {
    readonly kind: "NonNull";
    readonly value: XmlKnowledge;
};
export function makeXmlValue(source: string): XmlValue {
    try {
        source = langruntime.checkedString(source);
        const unresolvedFlavor: number = 0;
        const characters = langruntime.textView(source);
        let index: number = 0;
        while (index < characters.length) {
            if (langruntime.indexView(characters, langruntime.checkedIndex(index)) === "\0") {
                return xmlUnresolved(unresolvedFlavor);
            }
            index = langruntime.checkedAdd(index, 1);
        }
        return { kind: "Value", value: source };
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export function xmlFromRenderedText(input: TextValue): XmlValue {
    try {
        let unresolvedFlavor: number = 0;
        if (input.kind === "Unknown") {
            unresolvedFlavor = langruntime.checkedI32(1);
        }
        if (input.kind === "NonNull") {
            if (unresolvedFlavor < 1) {
                unresolvedFlavor = langruntime.checkedI32(1);
            }
        }
        if (input.kind === "Unimplemented") {
            unresolvedFlavor = langruntime.checkedI32(2);
        }
        if (input.kind === "Error") {
            const error: SqlError = input.value;
            return { kind: "Error", value: error };
        }
        if (input.kind === "Null") {
            return { kind: "Null" };
        }
        if (input.kind === "Value") {
            const value: string = langruntime.checkedString(input.value);
            const checked: XmlValue = makeXmlValue(value);
            if (checked.kind === "Value") {
                const source: string = langruntime.checkedString(checked.value);
                return { kind: "RenderedText", value: source };
            }
        }
        return xmlUnresolved(unresolvedFlavor);
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export function makeXmlKnowledge(document: BoolValue, content: BoolValue): XmlValue {
    let unresolvedFlavor: number = 0;
    if (document.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (content.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (document.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (content.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    let validDocument: boolean = equalBoolValue(document, { kind: "Unknown" }) || equalBoolValue(document, { kind: "Unimplemented" });
    let validContent: boolean = equalBoolValue(content, { kind: "Unknown" }) || equalBoolValue(content, { kind: "Unimplemented" });
    if (document.kind === "Value") {
        validDocument = langruntime.checkedBool(true);
    }
    if (content.kind === "Value") {
        validContent = langruntime.checkedBool(true);
    }
    if (validDocument === false || validContent === false) {
        return xmlUnresolved(unresolvedFlavor);
    }
    if (equalBoolValue(document, { kind: "Value", value: true }) && equalBoolValue(content, { kind: "Value", value: false })) {
        return xmlUnresolved(unresolvedFlavor);
    }
    let actualDocument: BoolValue = document;
    let actualContent: BoolValue = content;
    if (equalBoolValue(document, { kind: "Value", value: true })) {
        actualContent = { kind: "Value", value: true };
    }
    if (equalBoolValue(content, { kind: "Value", value: false })) {
        actualDocument = { kind: "Value", value: false };
    }
    return { kind: "NonNull", value: { document: actualDocument, content: actualContent } };
}
export function makeInt4Value(value: number): Int4Value {
    value = langruntime.checkedI32(value);
    return { kind: "Value", value: value };
}
export function int8Unknown(): Int8Value {
    return { kind: "Unknown" };
}
export function int8Null(): Int8Value {
    return { kind: "Null" };
}
export function makeInt8Value(value: bigint): Int8Value {
    value = langruntime.checkedI64(value);
    return { kind: "Value", value: value };
}
export function textUnknown(): TextValue {
    return { kind: "Unknown" };
}
export function textNull(): TextValue {
    return { kind: "Null" };
}
export function makeTextValue(value: string): TextValue {
    value = langruntime.checkedString(value);
    return { kind: "Value", value: value };
}
export function boolNull(): BoolValue {
    return { kind: "Null" };
}
export function makeBoolValue(value: boolean): BoolValue {
    value = langruntime.checkedBool(value);
    return { kind: "Value", value: value };
}
export type CheckOutcome = {
    readonly kind: "True";
} | {
    readonly kind: "False";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function equalCheckOutcome(left: CheckOutcome, right: CheckOutcome): boolean {
    if (left.kind !== right.kind)
        return false;
    if (left.kind === "Error" && right.kind === "Error")
        return equalSqlError(left.value, right.value);
    return true;
}
export function checkEngineLengthRequirement(): number {
    return 512;
}
export function checkRequirementMessage(reason: number): TextValue {
    try {
        reason = langruntime.checkedI32(reason);
        if (reason <= 0 || reason > 2047) {
            return { kind: "Unknown" };
        }
        const output = langruntime.textBuffer("");
        if (!(langruntime.checkedSignedRemainder((langruntime.checkedSignedDivide(reason, 1)), 2) === 0)) {
            langruntime.bufferAppend(output, "XPath decimal conversion needs sql.codegen.checks.xpathPowerOfTenBits captured from the target PostgreSQL. ");
        }
        if (!(langruntime.checkedSignedRemainder((langruntime.checkedSignedDivide(reason, 2)), 2) === 0)) {
            langruntime.bufferAppend(output, "XPath evaluation reaches a cyclic XML traversal that cannot be completed locally. ");
        }
        if (!(langruntime.checkedSignedRemainder((langruntime.checkedSignedDivide(reason, 4)), 2) === 0)) {
            langruntime.bufferAppend(output, "The reached XPath operation or XML serialization is not implemented by the local evaluator. ");
        }
        if (!(langruntime.checkedSignedRemainder((langruntime.checkedSignedDivide(reason, 8)), 2) === 0)) {
            langruntime.bufferAppend(output, "XPath evaluation needs sql.codegen.checks.xpathRecursionLimit for the target PostgreSQL XML library. ");
        }
        if (!(langruntime.checkedSignedRemainder((langruntime.checkedSignedDivide(reason, 16)), 2) === 0)) {
            langruntime.bufferAppend(output, "XPath numeric XML output needs sql.codegen.checks.extraFloatDigits matching the PostgreSQL session. ");
        }
        if (!(langruntime.checkedSignedRemainder((langruntime.checkedSignedDivide(reason, 32)), 2) === 0)) {
            langruntime.bufferAppend(output, "XPath document serialization depends on unavailable native XML notation ordering. ");
        }
        if (!(langruntime.checkedSignedRemainder((langruntime.checkedSignedDivide(reason, 64)), 2) === 0)) {
            langruntime.bufferAppend(output, "XPath evaluation needs sql.codegen.checks.serverEncoding: UTF8. ");
        }
        if (!(langruntime.checkedSignedRemainder((langruntime.checkedSignedDivide(reason, 128)), 2) === 0)) {
            langruntime.bufferAppend(output, "XPath evaluation needs the original XML storage bytes for this rendered value. ");
        }
        if (!(langruntime.checkedSignedRemainder((langruntime.checkedSignedDivide(reason, 256)), 2) === 0)) {
            langruntime.bufferAppend(output, "XPath evaluation needs complete namespace mapping values. ");
        }
        if (!(langruntime.checkedSignedRemainder((langruntime.checkedSignedDivide(reason, 512)), 2) === 0)) {
            langruntime.bufferAppend(output, "A text the check builds is longer than the longest string or array the JavaScript engine holds; the server builds it or runs out of memory, which no setting declares. ");
        }
        if (!(langruntime.checkedSignedRemainder((langruntime.checkedSignedDivide(reason, 1024)), 2) === 0)) {
            langruntime.bufferAppend(output, "XPath number text near a power-of-ten log10 boundary needs sql.codegen.checks.mathLibrary: musl. ");
        }
        if (langruntime.bufferedText(output) === "") {
            return { kind: "Unknown" };
        }
        return { kind: "Value", value: langruntime.bufferedText(output) };
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export interface SqlError {
    readonly state: number;
    readonly message: string;
}
export function equalSqlError(left: SqlError, right: SqlError): boolean {
    return left.state === right.state && left.message === right.message;
}
export function makeSqlErrorMessage(state: number, message: string): SqlError {
    state = langruntime.checkedIndex(state);
    message = langruntime.checkedString(message);
    return { state: state, message: message };
}
export interface SqlErrorDescription {
    message: string;
}
const sqlErrorNumericOutOfRange = 3452547;
const sqlErrorNotNullViolation = 3505682;
const sqlErrorCheckViolation = 3505720;
const sqlErrorDatatypeMismatch = 6822148;
const sqlErrorCardinalityViolation = 3405888;
const sqlErrorNullValueNotAllowed = 3452548;
const sqlErrorInvalidDatetimeFormat = 3452551;
const sqlErrorDatetimeFieldOverflow = 3452552;
const sqlErrorTimezoneDisplacement = 3452553;
const sqlErrorInvalidUseOfEscape = 3452556;
const sqlErrorZeroLengthCharacterString = 3452559;
const sqlErrorInvalidXmlDocument = 3452566;
const sqlErrorNotXmlDocument = 3452565;
const sqlErrorInvalidXmlContent = 3452567;
const sqlErrorInvalidXmlComment = 3452572;
const sqlErrorInvalidXmlProcessingInstruction = 3452573;
const sqlErrorDivisionByZero = 3452582;
const sqlErrorInvalidFrameSize = 3452583;
const sqlErrorSubstring = 3452581;
const sqlErrorInvalidRegex = 3452591;
const sqlErrorInvalidLogarithm = 3452594;
const sqlErrorInvalidPower = 3452595;
const sqlErrorInvalidWidthBucket = 3452596;
const sqlErrorInvalidParameter = 3452619;
const sqlErrorInvalidEscape = 3452621;
const sqlErrorInvalidTextRepresentation = 3484946;
const sqlErrorUndefinedObject = 6820852;
const sqlErrorSyntax = 6819553;
const sqlErrorStringLengthMismatch = 3452622;
const sqlErrorStringRightTruncation = 3452545;
const sqlErrorArraySubscript = 3452630;
const sqlErrorFeatureNotSupported = 466560;
const sqlErrorProgramLimit = 8584704;
const sqlErrorInternal = 56966976;
const sqlErrorObjectNotReady = 8631360;
const sqlErrorJsonDatetime = 3452653;
const sqlErrorJsonNonNumeric = 3452658;
const sqlErrorJsonSubscript = 3452655;
const sqlErrorJsonArray = 3452661;
const sqlErrorJsonMember = 3452662;
const sqlErrorJsonNumber = 3452663;
const sqlErrorJsonObject = 3452664;
const sqlErrorJsonSingleton = 3452660;
export function sqlErrorMessage(error: SqlError): SqlErrorDescription {
    if (!(error.message === "")) {
        return { message: error.message };
    }
    if (error.state === sqlErrorDatatypeMismatch) {
        return { message: "could not convert row type" };
    }
    if (error.state === sqlErrorZeroLengthCharacterString) {
        return { message: "zero-length character string" };
    }
    if (error.state === sqlErrorInvalidXmlProcessingInstruction) {
        return { message: "invalid XML processing instruction" };
    }
    if (error.state === sqlErrorNotXmlDocument) {
        return { message: "not an XML document" };
    }
    if (error.state === sqlErrorInvalidXmlDocument) {
        return { message: "invalid XML document" };
    }
    if (error.state === sqlErrorInvalidXmlContent) {
        return { message: "invalid XML content" };
    }
    if (error.state === sqlErrorInvalidXmlComment) {
        return { message: "invalid XML comment" };
    }
    if (error.state === sqlErrorCardinalityViolation) {
        return { message: "cardinality violation" };
    }
    if (error.state === sqlErrorNotNullViolation) {
        return { message: "not-null constraint violation" };
    }
    if (error.state === sqlErrorCheckViolation) {
        return { message: "check constraint violation" };
    }
    if (error.state === sqlErrorObjectNotReady) {
        return { message: "object not in prerequisite state" };
    }
    if (error.state === sqlErrorNullValueNotAllowed) {
        return { message: "null value not allowed" };
    }
    if (error.state === sqlErrorJsonDatetime) {
        return { message: "invalid argument for SQL/JSON datetime function" };
    }
    if (error.state === sqlErrorJsonNonNumeric) {
        return { message: "non-numeric SQL/JSON item" };
    }
    if (error.state === sqlErrorJsonSubscript) {
        return { message: "invalid SQL/JSON subscript" };
    }
    if (error.state === sqlErrorJsonArray) {
        return { message: "SQL/JSON array not found" };
    }
    if (error.state === sqlErrorJsonMember) {
        return { message: "SQL/JSON member not found" };
    }
    if (error.state === sqlErrorJsonNumber) {
        return { message: "SQL/JSON number not found" };
    }
    if (error.state === sqlErrorJsonObject) {
        return { message: "SQL/JSON object not found" };
    }
    if (error.state === sqlErrorJsonSingleton) {
        return { message: "singleton SQL/JSON item required" };
    }
    if (error.state === sqlErrorSyntax) {
        return { message: "syntax error" };
    }
    if (error.state === sqlErrorUndefinedObject) {
        return { message: "undefined object" };
    }
    if (error.state === sqlErrorFeatureNotSupported) {
        return { message: "feature not supported" };
    }
    if (error.state === sqlErrorInvalidFrameSize) {
        return { message: "invalid preceding or following size" };
    }
    if (error.state === sqlErrorInvalidEscape) {
        return { message: "invalid escape sequence" };
    }
    if (error.state === sqlErrorInvalidUseOfEscape) {
        return { message: "invalid use of escape character" };
    }
    if (error.state === sqlErrorInternal) {
        return { message: "internal error" };
    }
    if (error.state === sqlErrorSubstring) {
        return { message: "substring error" };
    }
    if (error.state === sqlErrorArraySubscript) {
        return { message: "array subscript error" };
    }
    if (error.state === sqlErrorProgramLimit) {
        return { message: "program limit exceeded" };
    }
    if (error.state === sqlErrorStringRightTruncation) {
        return { message: "string data right truncation" };
    }
    if (error.state === sqlErrorStringLengthMismatch) {
        return { message: "string data length mismatch" };
    }
    if (error.state === sqlErrorInvalidTextRepresentation) {
        return { message: "invalid text representation" };
    }
    if (error.state === sqlErrorNumericOutOfRange) {
        return { message: "numeric value out of range" };
    }
    if (error.state === sqlErrorInvalidDatetimeFormat) {
        return { message: "invalid date/time format" };
    }
    if (error.state === sqlErrorDatetimeFieldOverflow) {
        return { message: "date/time field value out of range" };
    }
    if (error.state === sqlErrorTimezoneDisplacement) {
        return { message: "time zone displacement out of range" };
    }
    if (error.state === sqlErrorDivisionByZero) {
        return { message: "division by zero" };
    }
    if (error.state === sqlErrorInvalidLogarithm) {
        return { message: "invalid argument for logarithm" };
    }
    if (error.state === sqlErrorInvalidPower) {
        return { message: "invalid argument for power function" };
    }
    if (error.state === sqlErrorInvalidWidthBucket) {
        return { message: "invalid argument for width_bucket function" };
    }
    if (error.state === sqlErrorInvalidRegex) {
        return { message: "invalid regular expression" };
    }
    if (error.state === sqlErrorInvalidParameter) {
        return { message: "invalid parameter value" };
    }
    return { message: "SQL evaluation failed" };
}
export type BoolValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: boolean;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function equalBoolValue(left: BoolValue, right: BoolValue): boolean {
    if (left.kind !== right.kind)
        return false;
    if (left.kind === "Value" && right.kind === "Value")
        return left.value === right.value;
    if (left.kind === "Error" && right.kind === "Error")
        return equalSqlError(left.value, right.value);
    return true;
}
export function checkFromBool(value: BoolValue): CheckOutcome {
    let unresolvedFlavor: number = 0;
    if (value.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (value.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (value.kind === "Error") {
        const error: SqlError = value.value;
        return { kind: "Error", value: error };
    }
    let conditionFlavor8484: number = unresolvedFlavor;
    if (value.kind === "Unknown") {
        if (conditionFlavor8484 < 1) {
            conditionFlavor8484 = langruntime.checkedI32(1);
        }
    }
    if (value.kind === "Unimplemented") {
        conditionFlavor8484 = langruntime.checkedI32(2);
    }
    if (equalBoolValue(value, { kind: "Unknown" }) || equalBoolValue(value, { kind: "Unimplemented" })) {
        return checkUnresolved(conditionFlavor8484);
    }
    if (equalBoolValue(value, { kind: "Null" })) {
        return { kind: "Null" };
    }
    if (equalBoolValue(value, { kind: "Value", value: false })) {
        return { kind: "False" };
    }
    return { kind: "True" };
}
export function int4IsNull(value: Int4Value): BoolValue {
    let unresolvedFlavor: number = 0;
    if (value.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (value.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (value.kind === "Error") {
        const error: SqlError = value.value;
        return { kind: "Error", value: error };
    }
    let conditionFlavor8694: number = unresolvedFlavor;
    if (value.kind === "Unknown") {
        if (conditionFlavor8694 < 1) {
            conditionFlavor8694 = langruntime.checkedI32(1);
        }
    }
    if (value.kind === "Unimplemented") {
        conditionFlavor8694 = langruntime.checkedI32(2);
    }
    if (equalInt4Value(value, { kind: "Unknown" }) || equalInt4Value(value, { kind: "Unimplemented" })) {
        return boolUnresolved(conditionFlavor8694);
    }
    return { kind: "Value", value: equalInt4Value(value, { kind: "Null" }) };
}
export function int8IsNull(value: Int8Value): BoolValue {
    let unresolvedFlavor: number = 0;
    if (value.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (value.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (value.kind === "Error") {
        const error: SqlError = value.value;
        return { kind: "Error", value: error };
    }
    let conditionFlavor8824: number = unresolvedFlavor;
    if (value.kind === "Unknown") {
        if (conditionFlavor8824 < 1) {
            conditionFlavor8824 = langruntime.checkedI32(1);
        }
    }
    if (value.kind === "Unimplemented") {
        conditionFlavor8824 = langruntime.checkedI32(2);
    }
    if (equalInt8Value(value, { kind: "Unknown" }) || equalInt8Value(value, { kind: "Unimplemented" })) {
        return boolUnresolved(conditionFlavor8824);
    }
    return { kind: "Value", value: equalInt8Value(value, { kind: "Null" }) };
}
export function boolIsNull(value: BoolValue): BoolValue {
    let unresolvedFlavor: number = 0;
    if (value.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (value.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (value.kind === "Error") {
        const error: SqlError = value.value;
        return { kind: "Error", value: error };
    }
    let conditionFlavor9084: number = unresolvedFlavor;
    if (value.kind === "Unknown") {
        if (conditionFlavor9084 < 1) {
            conditionFlavor9084 = langruntime.checkedI32(1);
        }
    }
    if (value.kind === "Unimplemented") {
        conditionFlavor9084 = langruntime.checkedI32(2);
    }
    if (equalBoolValue(value, { kind: "Unknown" }) || equalBoolValue(value, { kind: "Unimplemented" })) {
        return boolUnresolved(conditionFlavor9084);
    }
    return { kind: "Value", value: equalBoolValue(value, { kind: "Null" }) };
}
export type NumericValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: NumericVar;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function copyNumericValue(value: NumericValue): NumericValue {
    switch (value.kind) {
        case "Unknown": return { kind: "Unknown" };
        case "Unimplemented": return { kind: "Unimplemented" };
        case "Null": return { kind: "Null" };
        case "Value": return { kind: "Value", value: copyNumericVar(value.value) };
        case "Error": return { kind: "Error", value: value.value };
    }
}
export function makeNumericValue(value: string): NumericValue {
    try {
        value = langruntime.checkedString(value);
        const layout: NumericLayout = copyNumericLayout(numericParts(value));
        if (layout.valid === false) {
            return numericUnresolved(0);
        }
        if (layout.special === 3) {
            return { kind: "Value", value: numericVarSpecial(numericSignNan) };
        }
        if (layout.special === 2) {
            return { kind: "Value", value: numericVarSpecial(numericSignPinf) };
        }
        if (layout.special === 0) {
            return { kind: "Value", value: numericVarSpecial(numericSignNinf) };
        }
        const chars = langruntime.textView(value);
        let index: number = 0;
        let point: boolean = false;
        let power: boolean = false;
        let fractional: number = 0;
        let exponent: number = 0;
        let exponentSign: number = 1;
        while (index < chars.length) {
            const digit: number = numericDigit(langruntime.indexView(chars, langruntime.checkedIndex(index)));
            if (digit >= 0) {
                if (power) {
                    exponent = langruntime.checkedI32(langruntime.checkedSignedAdd(langruntime.checkedSignedMultiply(exponent, 10), digit));
                }
                else if (point) {
                    fractional = langruntime.checkedI32(langruntime.checkedSignedAdd(fractional, 1));
                }
            }
            else if (langruntime.indexView(chars, langruntime.checkedIndex(index)) === ".") {
                point = langruntime.checkedBool(true);
            }
            else if (langruntime.indexView(chars, langruntime.checkedIndex(index)) === "e" || langruntime.indexView(chars, langruntime.checkedIndex(index)) === "E") {
                power = langruntime.checkedBool(true);
            }
            else if (power && langruntime.indexView(chars, langruntime.checkedIndex(index)) === "-") {
                exponentSign = langruntime.checkedI32(langruntime.checkedSignedNegate(1));
            }
            index = langruntime.checkedAdd(index, 1);
        }
        let dscale: number = langruntime.checkedSignedSubtract(fractional, langruntime.checkedSignedMultiply(exponent, exponentSign));
        if (dscale < 0) {
            dscale = langruntime.checkedI32(0);
        }
        let digits: number[] = [];
        if (layout.sign === 0) {
            return { kind: "Value", value: { sign: 1, weight: 0, dscale: dscale, digits: digits } };
        }
        let weight: number = langruntime.checkedSignedDivide(layout.weight, 4);
        if (langruntime.checkedSignedRemainder(layout.weight, 4) < 0) {
            weight = langruntime.checkedI32(langruntime.checkedSignedSubtract(weight, 1));
        }
        let leading: number = langruntime.checkedSignedSubtract(langruntime.checkedSignedAdd(langruntime.checkedSignedMultiply(weight, 4), 3), layout.weight);
        let emitted: number = 0;
        let group: number = 0;
        index = langruntime.checkedIndex(layout.first);
        while (index < layout.end || !(langruntime.checkedSignedRemainder(emitted, 4) === 0)) {
            let decimal: number = 0;
            if (leading > 0) {
                leading = langruntime.checkedI32(langruntime.checkedSignedSubtract(leading, 1));
            }
            else if (index < layout.end) {
                decimal = langruntime.checkedI32(numericDigit(langruntime.indexView(chars, langruntime.checkedIndex(index))));
                while (decimal < 0) {
                    index = langruntime.checkedAdd(index, 1);
                    decimal = langruntime.checkedI32(numericDigit(langruntime.indexView(chars, langruntime.checkedIndex(index))));
                }
                index = langruntime.checkedAdd(index, 1);
            }
            group = langruntime.checkedI32(langruntime.checkedSignedAdd(langruntime.checkedSignedMultiply(group, 10), decimal));
            emitted = langruntime.checkedI32(langruntime.checkedSignedAdd(emitted, 1));
            if (langruntime.checkedSignedRemainder(emitted, 4) === 0) {
                langruntime.pushIndex(digits, langruntime.indexFromI32(group, 0));
                group = langruntime.checkedI32(0);
            }
        }
        return { kind: "Value", value: { sign: layout.sign, weight: weight, dscale: dscale, digits: digits } };
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export function numericUnknown(): NumericValue {
    return { kind: "Unknown" };
}
export function numericNull(): NumericValue {
    return { kind: "Null" };
}
export interface JsonPayload {
    readonly source: string;
    readonly kind: number;
    readonly depth: number;
}
export type JsonValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "NonNull";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: JsonPayload;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function makeJsonValue(source: string): JsonValue {
    try {
        source = langruntime.checkedString(source);
        const unresolvedFlavor: number = 0;
        const syntax: JsonSyntaxLayout = copyJsonSyntaxLayout(jsonSyntaxScan(source));
        if (syntax.valid === false) {
            return jsonUnresolved(unresolvedFlavor);
        }
        return { kind: "Value", value: { source: source, kind: syntax.kind, depth: syntax.maxDepth } };
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export interface JsonbNode {
    readonly kind: number;
    readonly child: number;
    readonly next: number;
    readonly keyStart: number;
    readonly keyEnd: number;
    readonly textStart: number;
    readonly textEnd: number;
}
export function copyJsonbNode(value: JsonbNode): JsonbNode {
    return { kind: langruntime.checkedI32(value.kind), child: langruntime.checkedIndex(value.child), next: langruntime.checkedIndex(value.next), keyStart: langruntime.checkedIndex(value.keyStart), keyEnd: langruntime.checkedIndex(value.keyEnd), textStart: langruntime.checkedIndex(value.textStart), textEnd: langruntime.checkedIndex(value.textEnd) };
}
export interface JsonbPayload {
    readonly characters: langruntime.Characters;
    readonly nodes: JsonbNode[];
    readonly root: number;
}
export function copyJsonbPayload(value: JsonbPayload): JsonbPayload {
    return { characters: langruntime.checkedCharacters(value.characters), nodes: langruntime.checkedStructs(value.nodes, copyJsonbNode), root: langruntime.checkedIndex(value.root) };
}
export interface JsonbKnowledge {
    readonly maximum: bigint;
    readonly kind: number;
    readonly length: number;
    readonly shape: JsonbPayload;
}
export function copyJsonbKnowledge(value: JsonbKnowledge): JsonbKnowledge {
    return { maximum: langruntime.checkedI64(value.maximum), kind: langruntime.checkedI32(value.kind), length: langruntime.checkedI32(value.length), shape: copyJsonbPayload(value.shape) };
}
export type JsonbValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "NonNull";
    readonly value: JsonbKnowledge;
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: JsonbPayload;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function copyJsonbValue(value: JsonbValue): JsonbValue {
    switch (value.kind) {
        case "Unknown": return { kind: "Unknown" };
        case "Unimplemented": return { kind: "Unimplemented" };
        case "NonNull": return { kind: "NonNull", value: copyJsonbKnowledge(value.value) };
        case "Null": return { kind: "Null" };
        case "Value": return { kind: "Value", value: copyJsonbPayload(value.value) };
        case "Error": return { kind: "Error", value: value.value };
    }
}
export function makeJsonbValue(source: string): JsonbValue {
    try {
        source = langruntime.checkedString(source);
        const unresolvedFlavor: number = 0;
        const parsed: JsonbValue = jsonbParseText({ kind: "Value", value: source }, false);
        if (parsed.kind === "Error") {
            return jsonbUnresolved(unresolvedFlavor);
        }
        return parsed;
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export function jsonbFromCoercedValue(input: JsonbValue): JsonbValue {
    try {
        input = copyJsonbValue(input);
        let unresolvedFlavor: number = 0;
        if (input.kind === "Unknown") {
            unresolvedFlavor = langruntime.checkedI32(1);
        }
        if (input.kind === "Unimplemented") {
            unresolvedFlavor = langruntime.checkedI32(2);
        }
        if (input.kind === "Value") {
            const value: JsonbPayload = copyJsonbPayload(input.value);
            if (jsonbInputValid(value) === false) {
                return jsonbUnresolved(unresolvedFlavor);
            }
            const source: TextValue = jsonbRender({ kind: "Value", value: value }, false, false);
            if (source.kind === "Value") {
                const text: string = langruntime.checkedString(source.value);
                return makeJsonbValue(text);
            }
            return jsonbUnresolved(unresolvedFlavor);
        }
        return input;
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export interface NetworkAddress {
    readonly family: number;
    readonly prefix: number;
    readonly word0: number;
    readonly word1: number;
    readonly word2: number;
    readonly word3: number;
    readonly word4: number;
    readonly word5: number;
    readonly word6: number;
    readonly word7: number;
}
export type BitValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: string;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function equalBitValue(left: BitValue, right: BitValue): boolean {
    if (left.kind !== right.kind)
        return false;
    if (left.kind === "Value" && right.kind === "Value")
        return left.value === right.value;
    if (left.kind === "Error" && right.kind === "Error")
        return equalSqlError(left.value, right.value);
    return true;
}
export function makeBitValue(value: string): BitValue {
    try {
        value = langruntime.checkedString(value);
        const unresolvedFlavor: number = 0;
        const chars = langruntime.textView(value);
        if (chars.length > 2147483640) {
            return bitUnresolved(unresolvedFlavor);
        }
        let index: number = 0;
        while (index < chars.length) {
            if (!(langruntime.indexView(chars, langruntime.checkedIndex(index)) === "0") && !(langruntime.indexView(chars, langruntime.checkedIndex(index)) === "1")) {
                return bitUnresolved(unresolvedFlavor);
            }
            index = langruntime.checkedAdd(index, 1);
        }
        return { kind: "Value", value: value };
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export type ByteaValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: string;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
} | {
    readonly kind: "Unspecified";
    readonly value: number;
};
export function makeByteaValue(value: string): ByteaValue {
    try {
        value = langruntime.checkedString(value);
        const unresolvedFlavor: number = 0;
        const chars = langruntime.textView(value);
        let even: boolean = true;
        const output = langruntime.textBuffer("");
        let index: number = 0;
        while (index < chars.length) {
            const character: string = langruntime.asciiLowercase(langruntime.indexView(chars, langruntime.checkedIndex(index)));
            const code: number = langruntime.checkedChar(character).codePointAt(0)!;
            if ((code < 48 || code > 57) && (code < 97 || code > 102)) {
                return byteaUnresolved(unresolvedFlavor);
            }
            langruntime.bufferAppend(output, langruntime.checkedChar(character));
            even = langruntime.checkedBool(even === false);
            index = langruntime.checkedAdd(index, 1);
        }
        if (even === false) {
            return byteaUnresolved(unresolvedFlavor);
        }
        return { kind: "Value", value: langruntime.bufferedText(output) };
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export interface MacAddress {
    readonly word0: number;
    readonly word1: number;
    readonly word2: number;
    readonly word3: number;
}
export interface Uuid {
    readonly word0: number;
    readonly word1: number;
    readonly word2: number;
    readonly word3: number;
    readonly word4: number;
    readonly word5: number;
    readonly word6: number;
    readonly word7: number;
}
export function float8Number(bits: bigint): number {
    bits = langruntime.checkedI64(bits);
    return langruntime.f64FromI64Bits(bits);
}
export type TimeValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: bigint;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function equalTimeValue(left: TimeValue, right: TimeValue): boolean {
    if (left.kind !== right.kind)
        return false;
    if (left.kind === "Value" && right.kind === "Value")
        return left.value === right.value;
    if (left.kind === "Error" && right.kind === "Error")
        return equalSqlError(left.value, right.value);
    return true;
}
export function makeTimeValue(time: bigint): TimeValue {
    time = langruntime.checkedI64(time);
    const unresolvedFlavor: number = 0;
    if (time < 0n || time > 86400000000n) {
        return timeUnresolved(unresolvedFlavor);
    }
    return { kind: "Value", value: time };
}
export interface TimetzPayload {
    readonly time: bigint;
    readonly zone: number;
}
export function equalTimetzPayload(left: TimetzPayload, right: TimetzPayload): boolean {
    return left.time === right.time && left.zone === right.zone;
}
export type TimetzValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: TimetzPayload;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function equalTimetzValue(left: TimetzValue, right: TimetzValue): boolean {
    if (left.kind !== right.kind)
        return false;
    if (left.kind === "Value" && right.kind === "Value")
        return equalTimetzPayload(left.value, right.value);
    if (left.kind === "Error" && right.kind === "Error")
        return equalSqlError(left.value, right.value);
    return true;
}
export function makeTimetzValue(time: bigint, zone: number): TimetzValue {
    time = langruntime.checkedI64(time);
    zone = langruntime.checkedI32(zone);
    const unresolvedFlavor: number = 0;
    if (time < 0n || time > 86400000000n) {
        return timetzUnresolved(unresolvedFlavor);
    }
    return { kind: "Value", value: { time: time, zone: zone } };
}
export interface IntervalPayload {
    readonly months: number;
    readonly days: number;
    readonly time: bigint;
}
export type IntervalValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: IntervalPayload;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function makeIntervalValue(months: number, days: number, time: bigint): IntervalValue {
    months = langruntime.checkedI32(months);
    days = langruntime.checkedI32(days);
    time = langruntime.checkedI64(time);
    return { kind: "Value", value: { months: months, days: days, time: time } };
}
export interface PointPayload {
    readonly x: bigint;
    readonly y: bigint;
    readonly wireKnown: boolean;
}
export function copyPointPayload(value: PointPayload): PointPayload {
    return { x: langruntime.checkedI64(value.x), y: langruntime.checkedI64(value.y), wireKnown: langruntime.checkedBool(value.wireKnown) };
}
export interface LinePayload {
    readonly a: bigint;
    readonly b: bigint;
    readonly c: bigint;
    readonly wireKnown: boolean;
}
export interface LsegPayload {
    readonly x1: bigint;
    readonly y1: bigint;
    readonly x2: bigint;
    readonly y2: bigint;
    readonly wireKnown: boolean;
}
export interface BoxPayload {
    readonly highX: bigint;
    readonly highY: bigint;
    readonly lowX: bigint;
    readonly lowY: bigint;
    readonly wireKnown: boolean;
}
export function equalBoxPayload(left: BoxPayload, right: BoxPayload): boolean {
    return left.highX === right.highX && left.highY === right.highY && left.lowX === right.lowX && left.lowY === right.lowY && left.wireKnown === right.wireKnown;
}
export type BoxValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: BoxPayload;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
} | {
    readonly kind: "NonNull";
};
export function equalBoxValue(left: BoxValue, right: BoxValue): boolean {
    if (left.kind !== right.kind)
        return false;
    if (left.kind === "Value" && right.kind === "Value")
        return equalBoxPayload(left.value, right.value);
    if (left.kind === "Error" && right.kind === "Error")
        return equalSqlError(left.value, right.value);
    return true;
}
export interface CirclePayload {
    readonly x: bigint;
    readonly y: bigint;
    readonly radius: bigint;
    readonly wireKnown: boolean;
}
export interface PathPayload {
    readonly closed: boolean;
    readonly points: PointPayload[];
}
export function copyPathPayload(value: PathPayload): PathPayload {
    return { closed: langruntime.checkedBool(value.closed), points: langruntime.checkedStructs(value.points, copyPointPayload) };
}
export type PathValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: PathPayload;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function copyPathValue(value: PathValue): PathValue {
    switch (value.kind) {
        case "Unknown": return { kind: "Unknown" };
        case "Unimplemented": return { kind: "Unimplemented" };
        case "Null": return { kind: "Null" };
        case "Value": return { kind: "Value", value: copyPathPayload(value.value) };
        case "Error": return { kind: "Error", value: value.value };
    }
}
export function makePathValue(payload: PathPayload): PathValue {
    payload = copyPathPayload(payload);
    const unresolvedFlavor: number = 0;
    if (payload.points.length === 0) {
        return pathUnresolved(unresolvedFlavor);
    }
    return { kind: "Value", value: payload };
}
export interface PolygonPayload {
    readonly points: PointPayload[];
    readonly bounds: BoxValue;
}
export function copyPolygonPayload(value: PolygonPayload): PolygonPayload {
    return { points: langruntime.checkedStructs(value.points, copyPointPayload), bounds: value.bounds };
}
export type PolygonValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: PolygonPayload;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function copyPolygonValue(value: PolygonValue): PolygonValue {
    switch (value.kind) {
        case "Unknown": return { kind: "Unknown" };
        case "Unimplemented": return { kind: "Unimplemented" };
        case "Null": return { kind: "Null" };
        case "Value": return { kind: "Value", value: copyPolygonPayload(value.value) };
        case "Error": return { kind: "Error", value: value.value };
    }
}
function polygonCoordinateLess(left: bigint, right: bigint): boolean {
    left = langruntime.checkedI64(left);
    right = langruntime.checkedI64(right);
    const a: number = float8Number(left);
    const b: number = float8Number(right);
    if (!(b === b)) {
        return a === a;
    }
    return a < b;
}
function polygonCoordinateEqual(left: bigint, right: bigint): boolean {
    left = langruntime.checkedI64(left);
    right = langruntime.checkedI64(right);
    const a: number = float8Number(left);
    const b: number = float8Number(right);
    return a === b || (!(a === a) && !(b === b));
}
function polygonCoordinateKnown(point: PointPayload, y: boolean): boolean {
    y = langruntime.checkedBool(y);
    let bits: bigint = point.x;
    if (y) {
        bits = langruntime.checkedI64(point.y);
    }
    const value: number = float8Number(bits);
    return point.wireKnown || value === value;
}
function polygonCalculatedBounds(payload: PolygonPayload): BoxPayload {
    payload = copyPolygonPayload(payload);
    const first: PointPayload = langruntime.indexStruct(payload.points, langruntime.checkedIndex(0), copyPointPayload);
    let highX: bigint = first.x;
    let highY: bigint = first.y;
    let lowX: bigint = first.x;
    let lowY: bigint = first.y;
    let highXKnown: boolean = polygonCoordinateKnown(first, false);
    let highYKnown: boolean = polygonCoordinateKnown(first, true);
    let lowXKnown: boolean = highXKnown;
    let lowYKnown: boolean = highYKnown;
    let index: number = 1;
    while (index < payload.points.length) {
        const point: PointPayload = langruntime.indexStruct(payload.points, langruntime.checkedIndex(index), copyPointPayload);
        if (polygonCoordinateLess(point.x, lowX)) {
            lowX = langruntime.checkedI64(point.x);
            lowXKnown = langruntime.checkedBool(polygonCoordinateKnown(point, false));
        }
        if (polygonCoordinateLess(highX, point.x)) {
            highX = langruntime.checkedI64(point.x);
            highXKnown = langruntime.checkedBool(polygonCoordinateKnown(point, false));
        }
        if (polygonCoordinateLess(point.y, lowY)) {
            lowY = langruntime.checkedI64(point.y);
            lowYKnown = langruntime.checkedBool(polygonCoordinateKnown(point, true));
        }
        if (polygonCoordinateLess(highY, point.y)) {
            highY = langruntime.checkedI64(point.y);
            highYKnown = langruntime.checkedBool(polygonCoordinateKnown(point, true));
        }
        index = langruntime.checkedAdd(index, 1);
    }
    return { highX: highX, highY: highY, lowX: lowX, lowY: lowY, wireKnown: highXKnown && highYKnown && lowXKnown && lowYKnown };
}
function polygonBoundsAmbiguous(payload: PolygonPayload, bounds: BoxPayload): boolean {
    payload = copyPolygonPayload(payload);
    if (bounds.wireKnown === false) {
        return true;
    }
    let index: number = 0;
    while (index < payload.points.length) {
        const point: PointPayload = langruntime.indexStruct(payload.points, langruntime.checkedIndex(index), copyPointPayload);
        if ((polygonCoordinateEqual(point.x, bounds.highX) && !(point.x === bounds.highX)) || (polygonCoordinateEqual(point.x, bounds.lowX) && !(point.x === bounds.lowX)) || (polygonCoordinateEqual(point.y, bounds.highY) && !(point.y === bounds.highY)) || (polygonCoordinateEqual(point.y, bounds.lowY) && !(point.y === bounds.lowY))) {
            return true;
        }
        index = langruntime.checkedAdd(index, 1);
    }
    return false;
}
export function makePolygonValue(payload: PolygonPayload): PolygonValue {
    payload = copyPolygonPayload(payload);
    const unresolvedFlavor: number = 0;
    const maximumPoints: number = 134217725;
    const fallback: number = 0;
    const maximum: number = langruntime.indexFromI32(maximumPoints, fallback);
    if (payload.points.length === 0 || payload.points.length > maximum) {
        return polygonUnresolved(unresolvedFlavor);
    }
    const calculated: BoxPayload = polygonCalculatedBounds(copyPolygonPayload(payload));
    let bounds: BoxValue = payload.bounds;
    if (equalBoxValue(bounds, { kind: "Unknown" }) || equalBoxValue(bounds, { kind: "Unimplemented" })) {
        bounds = { kind: "NonNull" };
        if (polygonBoundsAmbiguous(copyPolygonPayload(payload), calculated) === false) {
            bounds = { kind: "Value", value: calculated };
        }
    }
    if (bounds.kind === "Value") {
        const actual: BoxPayload = bounds.value;
        if (polygonCoordinateEqual(actual.highX, calculated.highX) === false || polygonCoordinateEqual(actual.highY, calculated.highY) === false || polygonCoordinateEqual(actual.lowX, calculated.lowX) === false || polygonCoordinateEqual(actual.lowY, calculated.lowY) === false) {
            return polygonUnresolved(unresolvedFlavor);
        }
    }
    if (equalBoxValue(bounds, { kind: "Null" })) {
        return polygonUnresolved(unresolvedFlavor);
    }
    if (bounds.kind === "Error") {
        return polygonUnresolved(unresolvedFlavor);
    }
    return { kind: "Value", value: { points: payload.points, bounds: bounds } };
}
export interface AclitemPayload {
    readonly grantee: bigint;
    readonly grantor: bigint;
    readonly privileges: bigint;
    readonly grantOptions: bigint;
}
export function equalAclitemPayload(left: AclitemPayload, right: AclitemPayload): boolean {
    return left.grantee === right.grantee && left.grantor === right.grantor && left.privileges === right.privileges && left.grantOptions === right.grantOptions;
}
export interface AclitemCatalogPayload {
    readonly privileges: bigint;
    readonly grantOptions: bigint;
    readonly publicGrantee: boolean;
    readonly invalidGrantor: boolean;
}
export function equalAclitemCatalogPayload(left: AclitemCatalogPayload, right: AclitemCatalogPayload): boolean {
    return left.privileges === right.privileges && left.grantOptions === right.grantOptions && left.publicGrantee === right.publicGrantee && left.invalidGrantor === right.invalidGrantor;
}
export type AclitemValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: AclitemPayload;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
} | {
    readonly kind: "Catalog";
    readonly value: AclitemCatalogPayload;
};
export function equalAclitemValue(left: AclitemValue, right: AclitemValue): boolean {
    if (left.kind !== right.kind)
        return false;
    if (left.kind === "Value" && right.kind === "Value")
        return equalAclitemPayload(left.value, right.value);
    if (left.kind === "Error" && right.kind === "Error")
        return equalSqlError(left.value, right.value);
    if (left.kind === "Catalog" && right.kind === "Catalog")
        return equalAclitemCatalogPayload(left.value, right.value);
    return true;
}
export function makeAclitemValue(grantee: bigint, grantor: bigint, privileges: bigint, grantOptions: bigint): AclitemValue {
    grantee = langruntime.checkedI64(grantee);
    grantor = langruntime.checkedI64(grantor);
    privileges = langruntime.checkedI64(privileges);
    grantOptions = langruntime.checkedI64(grantOptions);
    const unresolvedFlavor: number = 0;
    if (grantee < 0n || grantee > 4294967295n || grantor < 0n || grantor > 4294967295n || privileges < 0n || privileges > 4294967295n || grantOptions < 0n || grantOptions > 4294967295n) {
        return aclitemUnresolved(unresolvedFlavor);
    }
    return { kind: "Value", value: { grantee: grantee, grantor: grantor, privileges: privileges, grantOptions: grantOptions } };
}
export function makeAclitemCatalogValue(privileges: bigint, grantOptions: bigint, publicGrantee: boolean, invalidGrantor: boolean): AclitemValue {
    privileges = langruntime.checkedI64(privileges);
    grantOptions = langruntime.checkedI64(grantOptions);
    publicGrantee = langruntime.checkedBool(publicGrantee);
    invalidGrantor = langruntime.checkedBool(invalidGrantor);
    const unresolvedFlavor: number = 0;
    if (privileges < 0n || privileges > 4294967295n || grantOptions < 0n || grantOptions > 4294967295n) {
        return aclitemUnresolved(unresolvedFlavor);
    }
    if (publicGrantee && invalidGrantor) {
        return makeAclitemValue(0n, 0n, privileges, grantOptions);
    }
    return { kind: "Catalog", value: { privileges: privileges, grantOptions: grantOptions, publicGrantee: publicGrantee, invalidGrantor: invalidGrantor } };
}
export type InternalCharValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: number;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function equalInternalCharValue(left: InternalCharValue, right: InternalCharValue): boolean {
    if (left.kind !== right.kind)
        return false;
    if (left.kind === "Value" && right.kind === "Value")
        return left.value === right.value;
    if (left.kind === "Error" && right.kind === "Error")
        return equalSqlError(left.value, right.value);
    return true;
}
export function makeInternalCharValue(units: number): InternalCharValue {
    units = langruntime.checkedI32(units);
    const unresolvedFlavor: number = 0;
    if (units < 0 || units > 255) {
        return internalCharUnresolved(unresolvedFlavor);
    }
    return { kind: "Value", value: units };
}
export type OidValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: bigint;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function equalOidValue(left: OidValue, right: OidValue): boolean {
    if (left.kind !== right.kind)
        return false;
    if (left.kind === "Value" && right.kind === "Value")
        return left.value === right.value;
    if (left.kind === "Error" && right.kind === "Error")
        return equalSqlError(left.value, right.value);
    return true;
}
export function makeOidValue(units: bigint): OidValue {
    units = langruntime.checkedI64(units);
    const unresolvedFlavor: number = 0;
    if (units < 0n || units > 4294967295n) {
        return oidUnresolved(unresolvedFlavor);
    }
    return { kind: "Value", value: units };
}
export type XidValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: bigint;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function makeXidValue(units: bigint): XidValue {
    units = langruntime.checkedI64(units);
    const unresolvedFlavor: number = 0;
    if (units < 0n || units > 4294967295n) {
        return xidUnresolved(unresolvedFlavor);
    }
    return { kind: "Value", value: units };
}
export type CidValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: bigint;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function makeCidValue(units: bigint): CidValue {
    units = langruntime.checkedI64(units);
    const unresolvedFlavor: number = 0;
    if (units < 0n || units > 4294967295n) {
        return cidUnresolved(unresolvedFlavor);
    }
    return { kind: "Value", value: units };
}
export interface SnapshotXid {
    readonly bits: bigint;
}
export function copySnapshotXid(value: SnapshotXid): SnapshotXid {
    return { bits: langruntime.checkedI64(value.bits) };
}
export interface SnapshotPayload {
    readonly xmin: bigint;
    readonly xmax: bigint;
    readonly xip: SnapshotXid[];
}
export function copySnapshotPayload(value: SnapshotPayload): SnapshotPayload {
    return { xmin: langruntime.checkedI64(value.xmin), xmax: langruntime.checkedI64(value.xmax), xip: langruntime.checkedStructs(value.xip, copySnapshotXid) };
}
export type SnapshotValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: SnapshotPayload;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function copySnapshotValue(value: SnapshotValue): SnapshotValue {
    switch (value.kind) {
        case "Unknown": return { kind: "Unknown" };
        case "Unimplemented": return { kind: "Unimplemented" };
        case "Null": return { kind: "Null" };
        case "Value": return { kind: "Value", value: copySnapshotPayload(value.value) };
        case "Error": return { kind: "Error", value: value.value };
    }
}
export function snapshotXidOrder(left: bigint, right: bigint): number {
    left = langruntime.checkedI64(left);
    right = langruntime.checkedI64(right);
    if (left < 0n && right >= 0n) {
        return 1;
    }
    if (left >= 0n && right < 0n) {
        return langruntime.checkedSignedNegate(1);
    }
    if (left < right) {
        return langruntime.checkedSignedNegate(1);
    }
    if (left > right) {
        return 1;
    }
    return 0;
}
export function snapshotCountFits(count: number): boolean {
    count = langruntime.checkedIndex(count);
    return count <= 134217724;
}
export function makeSnapshotValue(payload: SnapshotPayload): SnapshotValue {
    payload = copySnapshotPayload(payload);
    const unresolvedFlavor: number = 0;
    if (snapshotCountFits(payload.xip.length) === false) {
        return snapshotUnresolved(unresolvedFlavor);
    }
    if (langruntime.checkedI64Remainder(payload.xmin, 4294967296n) === 0n || langruntime.checkedI64Remainder(payload.xmax, 4294967296n) === 0n || snapshotXidOrder(payload.xmin, payload.xmax) > 0) {
        return snapshotUnresolved(unresolvedFlavor);
    }
    let index: number = 0;
    let previous: bigint = 0n;
    while (index < payload.xip.length) {
        const bits: bigint = langruntime.indexStruct(payload.xip, langruntime.checkedIndex(index), copySnapshotXid).bits;
        if (snapshotXidOrder(bits, payload.xmin) < 0 || snapshotXidOrder(bits, payload.xmax) > 0 || snapshotXidOrder(bits, previous) <= 0) {
            return snapshotUnresolved(unresolvedFlavor);
        }
        previous = langruntime.checkedI64(bits);
        index = langruntime.checkedAdd(index, 1);
    }
    return { kind: "Value", value: payload };
}
export type TidValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: bigint;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function equalTidValue(left: TidValue, right: TidValue): boolean {
    if (left.kind !== right.kind)
        return false;
    if (left.kind === "Value" && right.kind === "Value")
        return left.value === right.value;
    if (left.kind === "Error" && right.kind === "Error")
        return equalSqlError(left.value, right.value);
    return true;
}
export function makeTidValue(units: bigint): TidValue {
    units = langruntime.checkedI64(units);
    const unresolvedFlavor: number = 0;
    if (units < 0n || units > 281474976710655n) {
        return tidUnresolved(unresolvedFlavor);
    }
    return { kind: "Value", value: units };
}
export function jsonpathFromCoercedValue(input: JsonpathValue): JsonpathValue {
    try {
        input = copyJsonpathValue(input);
        let unresolvedFlavor: number = 0;
        if (input.kind === "Unknown") {
            unresolvedFlavor = langruntime.checkedI32(1);
        }
        if (input.kind === "Unimplemented") {
            unresolvedFlavor = langruntime.checkedI32(2);
        }
        if (input.kind === "StoredText") {
            const text: string = langruntime.checkedString(input.value);
            const characters = langruntime.textView(text);
            if (characters.length === 0) {
                return jsonpathUnresolved(unresolvedFlavor);
            }
            let index: number = 0;
            while (index < characters.length) {
                if (langruntime.indexView(characters, langruntime.checkedIndex(index)) === "\0") {
                    return jsonpathUnresolved(unresolvedFlavor);
                }
                index = langruntime.checkedAdd(index, 1);
            }
            return { kind: "StoredText", value: text };
        }
        if (input.kind === "Value") {
            const value: JsonpathPayload = copyJsonpathPayload(input.value);
            if (value.root === 0 || value.root >= value.nodes.length) {
                return jsonpathUnresolved(unresolvedFlavor);
            }
            let index: number = 0;
            while (index < value.characters.length) {
                if (langruntime.indexCharacters(value.characters, langruntime.checkedIndex(index)) === "\0") {
                    return jsonpathUnresolved(unresolvedFlavor);
                }
                index = langruntime.checkedAdd(index, 1);
            }
            let visited: number[] = [];
            langruntime.pushIndex(visited, 0);
            index = langruntime.checkedIndex(1);
            while (index < value.nodes.length) {
                if (jsonpathPayloadNodeValid(value, index) === false) {
                    return jsonpathUnresolved(unresolvedFlavor);
                }
                langruntime.pushIndex(visited, 0);
                index = langruntime.checkedAdd(index, 1);
            }
            let pending: JsonpathBoundaryVisit[] = [];
            langruntime.pushStruct(pending, { node: value.root, filters: 0, subscript: false, accessor: false, list: false }, copyJsonpathBoundaryVisit);
            let depth: number = 1;
            while (depth > 0) {
                depth = langruntime.checkedIndex(langruntime.checkedSubtract(depth, 1));
                const visit: JsonpathBoundaryVisit = copyJsonpathBoundaryVisit(langruntime.indexStruct(pending, langruntime.checkedIndex(depth), copyJsonpathBoundaryVisit));
                if (!(langruntime.indexNumber(visited, langruntime.checkedIndex(visit.node)) === 0)) {
                    return jsonpathUnresolved(unresolvedFlavor);
                }
                visited[langruntime.checkedIndexIn(visited, visit.node)] = langruntime.checkedIndex(1);
                const node: JsonpathNode = langruntime.indexStruct(value.nodes, langruntime.checkedIndex(visit.node), copyJsonpathNode);
                if (!((node.kind === jsonpathNodeSubscript) === visit.list)) {
                    return jsonpathUnresolved(unresolvedFlavor);
                }
                if (visit.list === false && !(jsonpathAccessorKind(node.kind) === visit.accessor)) {
                    return jsonpathUnresolved(unresolvedFlavor);
                }
                if (node.kind === jsonpathNodeCurrent && visit.filters === 0) {
                    return jsonpathUnresolved(unresolvedFlavor);
                }
                if (node.kind === jsonpathNodeLast && visit.subscript === false) {
                    return jsonpathUnresolved(unresolvedFlavor);
                }
                let child: number = 0;
                while (child < 3) {
                    let next: number = node.next;
                    let filters: number = visit.filters;
                    let subscript: boolean = visit.subscript;
                    let accessor: boolean = true;
                    let list: boolean = node.kind === jsonpathNodeSubscript;
                    if (child === 1) {
                        next = langruntime.checkedIndex(node.left);
                        accessor = langruntime.checkedBool(false);
                        list = langruntime.checkedBool(node.kind === jsonpathNodeIndex);
                        if (node.kind === jsonpathNodeFilter) {
                            filters = langruntime.checkedAdd(filters, 1);
                        }
                        if (node.kind === jsonpathNodeIndex || node.kind === jsonpathNodeSubscript) {
                            subscript = langruntime.checkedBool(true);
                        }
                    }
                    if (child === 2) {
                        next = langruntime.checkedIndex(node.right);
                        accessor = langruntime.checkedBool(false);
                        list = langruntime.checkedBool(false);
                        if (node.kind === jsonpathNodeSubscript) {
                            subscript = langruntime.checkedBool(true);
                        }
                    }
                    if (next > 0) {
                        const task: JsonpathBoundaryVisit = copyJsonpathBoundaryVisit({ node: next, filters: filters, subscript: subscript, accessor: accessor, list: list });
                        if (depth < pending.length) {
                            pending[langruntime.checkedIndexIn(pending, depth)] = copyJsonpathBoundaryVisit(task);
                        }
                        else {
                            langruntime.pushStruct(pending, task, copyJsonpathBoundaryVisit);
                        }
                        depth = langruntime.checkedAdd(depth, 1);
                    }
                    child = langruntime.checkedAdd(child, 1);
                }
            }
            return { kind: "Value", value: value };
        }
        return input;
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export interface TsvectorPosition {
    readonly position: number;
    readonly weight: number;
}
export function copyTsvectorPosition(value: TsvectorPosition): TsvectorPosition {
    return { position: langruntime.checkedI32(value.position), weight: langruntime.checkedI32(value.weight) };
}
export interface TsvectorLexeme {
    readonly text: string;
    readonly positions: TsvectorPosition[];
}
export function copyTsvectorLexeme(value: TsvectorLexeme): TsvectorLexeme {
    return { text: langruntime.checkedString(value.text), positions: langruntime.checkedStructs(value.positions, copyTsvectorPosition) };
}
export interface TsvectorPayload {
    readonly lexemes: TsvectorLexeme[];
    readonly nativeBytes: number;
}
export function copyTsvectorPayload(value: TsvectorPayload): TsvectorPayload {
    return { lexemes: langruntime.checkedStructs(value.lexemes, copyTsvectorLexeme), nativeBytes: langruntime.checkedI32(value.nativeBytes) };
}
export type TsvectorValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: TsvectorPayload;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function copyTsvectorValue(value: TsvectorValue): TsvectorValue {
    switch (value.kind) {
        case "Unknown": return { kind: "Unknown" };
        case "Unimplemented": return { kind: "Unimplemented" };
        case "Null": return { kind: "Null" };
        case "Value": return { kind: "Value", value: copyTsvectorPayload(value.value) };
        case "Error": return { kind: "Error", value: value.value };
    }
}
export function tsvectorLexemeBytes(input: string): number {
    input = langruntime.checkedString(input);
    const chars = langruntime.textView(input);
    let bytes: number = 0;
    let index: number = 0;
    while (index < chars.length) {
        const point: number = langruntime.checkedChar(langruntime.indexView(chars, langruntime.checkedIndex(index))).codePointAt(0)!;
        let width: number = 1;
        if (point === 0) {
            return langruntime.checkedSignedNegate(1);
        }
        if (point >= 65536) {
            width = langruntime.checkedI32(4);
        }
        else if (point >= 2048) {
            width = langruntime.checkedI32(3);
        }
        else if (point >= 128) {
            width = langruntime.checkedI32(2);
        }
        if (bytes > langruntime.checkedSignedSubtract(2147483647, width)) {
            return langruntime.checkedSignedNegate(1);
        }
        bytes = langruntime.checkedI32(langruntime.checkedSignedAdd(bytes, width));
        index = langruntime.checkedAdd(index, 1);
    }
    return bytes;
}
export function tsvectorLexemeOrder(left: string, right: string): number {
    left = langruntime.checkedString(left);
    right = langruntime.checkedString(right);
    const a = langruntime.textView(left);
    const b = langruntime.textView(right);
    let index: number = 0;
    while (index < a.length && index < b.length) {
        if ((langruntime.checkedChar(langruntime.indexView(a, langruntime.checkedIndex(index))).codePointAt(0)!) < (langruntime.checkedChar(langruntime.indexView(b, langruntime.checkedIndex(index))).codePointAt(0)!)) {
            return langruntime.checkedSignedNegate(1);
        }
        if ((langruntime.checkedChar(langruntime.indexView(a, langruntime.checkedIndex(index))).codePointAt(0)!) > (langruntime.checkedChar(langruntime.indexView(b, langruntime.checkedIndex(index))).codePointAt(0)!)) {
            return 1;
        }
        index = langruntime.checkedAdd(index, 1);
    }
    if (a.length < b.length) {
        return langruntime.checkedSignedNegate(1);
    }
    if (a.length > b.length) {
        return 1;
    }
    return 0;
}
export function tsvectorCanonicalBytes(input: TsvectorPayload): number {
    input = copyTsvectorPayload(input);
    if (input.lexemes.length > 1048575) {
        return langruntime.checkedSignedNegate(1);
    }
    let bytes: number = 0;
    let index: number = 0;
    while (index < input.lexemes.length) {
        const width: number = tsvectorLexemeBytes(langruntime.indexStruct(input.lexemes, langruntime.checkedIndex(index), copyTsvectorLexeme).text);
        if (width < 0 || width > 2047) {
            return langruntime.checkedSignedNegate(1);
        }
        bytes = langruntime.checkedI32(langruntime.checkedSignedAdd(bytes, width));
        const count: number = langruntime.indexStruct(input.lexemes, langruntime.checkedIndex(index), copyTsvectorLexeme).positions.length;
        if (count > 256) {
            return langruntime.checkedSignedNegate(1);
        }
        if (count > 0) {
            if (!(langruntime.checkedSignedRemainder(bytes, 2) === 0)) {
                bytes = langruntime.checkedI32(langruntime.checkedSignedAdd(bytes, 1));
            }
            bytes = langruntime.checkedI32(langruntime.checkedSignedAdd(langruntime.checkedSignedAdd(bytes, 2), langruntime.checkedSignedMultiply((langruntime.checkedI32(langruntime.checkedIndex(count))), 2)));
        }
        if (bytes > 1048575) {
            return langruntime.checkedSignedNegate(1);
        }
        index = langruntime.checkedAdd(index, 1);
    }
    return langruntime.checkedSignedAdd(langruntime.checkedSignedAdd(8, langruntime.checkedSignedMultiply((langruntime.checkedI32(langruntime.checkedIndex(input.lexemes.length))), 4)), bytes);
}
export function makeTsvectorValue(input: TsvectorPayload): TsvectorValue {
    try {
        input = copyTsvectorPayload(input);
        const unresolvedFlavor: number = 0;
        if (input.nativeBytes > 1073741823) {
            return tsvectorUnresolved(unresolvedFlavor);
        }
        if (tsvectorCanonicalBytes(input) < 0) {
            return tsvectorUnresolved(unresolvedFlavor);
        }
        if (!(input.nativeBytes === langruntime.checkedSignedNegate(1)) && input.nativeBytes < langruntime.checkedSignedAdd(8, langruntime.checkedSignedMultiply((langruntime.checkedI32(langruntime.checkedIndex(input.lexemes.length))), 4))) {
            return tsvectorUnresolved(unresolvedFlavor);
        }
        let index: number = 0;
        while (index < input.lexemes.length) {
            const text: string = langruntime.indexStruct(input.lexemes, langruntime.checkedIndex(index), copyTsvectorLexeme).text;
            if (text === "") {
                return tsvectorUnresolved(unresolvedFlavor);
            }
            if (index > 0 && tsvectorLexemeOrder(langruntime.indexStruct(input.lexemes, langruntime.checkedIndex(langruntime.checkedSubtract(index, 1)), copyTsvectorLexeme).text, text) > 0) {
                return tsvectorUnresolved(unresolvedFlavor);
            }
            let position: number = 0;
            let previous: number = langruntime.checkedSignedNegate(1);
            while (position < langruntime.indexStruct(input.lexemes, langruntime.checkedIndex(index), copyTsvectorLexeme).positions.length) {
                const value: TsvectorPosition = langruntime.indexStruct(langruntime.indexStruct(input.lexemes, langruntime.checkedIndex(index), copyTsvectorLexeme).positions, langruntime.checkedIndex(position), copyTsvectorPosition);
                if (value.position < 0 || value.position < previous || value.position > 16383 || value.weight < 0 || value.weight > 3) {
                    return tsvectorUnresolved(unresolvedFlavor);
                }
                previous = langruntime.checkedI32(value.position);
                position = langruntime.checkedAdd(position, 1);
            }
            index = langruntime.checkedAdd(index, 1);
        }
        return { kind: "Value", value: input };
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export interface TsqueryNode {
    readonly kind: number;
    readonly text: string;
    readonly weight: number;
    readonly prefix: boolean;
    readonly distance: number;
    readonly left: number;
    readonly right: number;
}
export function copyTsqueryNode(value: TsqueryNode): TsqueryNode {
    return { kind: langruntime.checkedI32(value.kind), text: langruntime.checkedString(value.text), weight: langruntime.checkedI32(value.weight), prefix: langruntime.checkedBool(value.prefix), distance: langruntime.checkedI32(value.distance), left: langruntime.checkedIndex(value.left), right: langruntime.checkedIndex(value.right) };
}
export interface TsqueryPayload {
    readonly nodes: TsqueryNode[];
    readonly root: number;
    readonly nativeBytes: number;
}
export function copyTsqueryPayload(value: TsqueryPayload): TsqueryPayload {
    return { nodes: langruntime.checkedStructs(value.nodes, copyTsqueryNode), root: langruntime.checkedIndex(value.root), nativeBytes: langruntime.checkedI32(value.nativeBytes) };
}
export type TsqueryValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: TsqueryPayload;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function copyTsqueryValue(value: TsqueryValue): TsqueryValue {
    switch (value.kind) {
        case "Unknown": return { kind: "Unknown" };
        case "Unimplemented": return { kind: "Unimplemented" };
        case "Null": return { kind: "Null" };
        case "Value": return { kind: "Value", value: copyTsqueryPayload(value.value) };
        case "Error": return { kind: "Error", value: value.value };
    }
}
export function makeTsqueryValue(input: TsqueryPayload): TsqueryValue {
    try {
        input = copyTsqueryPayload(input);
        const unresolvedFlavor: number = 0;
        if (input.nodes.length > 89478484) {
            return tsqueryUnresolved(unresolvedFlavor);
        }
        if (input.nativeBytes < langruntime.checkedSignedNegate(1) || input.nativeBytes > 1073741823) {
            return tsqueryUnresolved(unresolvedFlavor);
        }
        const count: number = langruntime.checkedI32(langruntime.checkedIndex(input.nodes.length));
        if (!(input.nativeBytes === langruntime.checkedSignedNegate(1)) && (BigInt(langruntime.checkedI32(input.nativeBytes))) < langruntime.checkedI64Add(8n, langruntime.checkedI64Multiply((BigInt(langruntime.checkedI32(count))), 12n))) {
            return tsqueryUnresolved(unresolvedFlavor);
        }
        if (input.nodes.length === 0) {
            if (!(input.root === 0)) {
                return tsqueryUnresolved(unresolvedFlavor);
            }
            return { kind: "Value", value: input };
        }
        if (!(input.root === langruntime.checkedSubtract(input.nodes.length, 1))) {
            return tsqueryUnresolved(unresolvedFlavor);
        }
        let stack: number[] = [];
        let depth: number = 0;
        let index: number = 0;
        while (index < input.nodes.length) {
            const node: TsqueryNode = langruntime.indexStruct(input.nodes, langruntime.checkedIndex(index), copyTsqueryNode);
            if (node.kind < 0 || node.kind > 4) {
                return tsqueryUnresolved(unresolvedFlavor);
            }
            if (node.kind === 0) {
                const width: number = tsvectorLexemeBytes(node.text);
                if (width < 0 || width > 2047) {
                    return tsqueryUnresolved(unresolvedFlavor);
                }
                if (node.weight < 0 || node.weight > 15 || !(node.distance === 0) || !(node.left === 0) || !(node.right === 0)) {
                    return tsqueryUnresolved(unresolvedFlavor);
                }
            }
            else {
                if (!(node.text === "") || !(node.weight === 0) || node.prefix) {
                    return tsqueryUnresolved(unresolvedFlavor);
                }
                if (!(node.kind === 4) && !(node.distance === 0)) {
                    return tsqueryUnresolved(unresolvedFlavor);
                }
                if (node.kind === 4 && (node.distance < langruntime.checkedSignedNegate(32768) || node.distance > 32767)) {
                    return tsqueryUnresolved(unresolvedFlavor);
                }
                if (node.kind === 1) {
                    if (depth < 1 || !(node.left === langruntime.indexNumber(stack, langruntime.checkedIndex(langruntime.checkedSubtract(depth, 1)))) || !(node.right === 0)) {
                        return tsqueryUnresolved(unresolvedFlavor);
                    }
                    depth = langruntime.checkedIndex(langruntime.checkedSubtract(depth, 1));
                }
                else {
                    if (depth < 2 || !(node.left === langruntime.indexNumber(stack, langruntime.checkedIndex(langruntime.checkedSubtract(depth, 2)))) || !(node.right === langruntime.indexNumber(stack, langruntime.checkedIndex(langruntime.checkedSubtract(depth, 1))))) {
                        return tsqueryUnresolved(unresolvedFlavor);
                    }
                    depth = langruntime.checkedIndex(langruntime.checkedSubtract(depth, 2));
                }
            }
            if (depth < stack.length) {
                stack[langruntime.checkedIndexIn(stack, depth)] = langruntime.checkedIndex(index);
            }
            else {
                langruntime.pushIndex(stack, index);
            }
            depth = langruntime.checkedAdd(depth, 1);
            index = langruntime.checkedAdd(index, 1);
        }
        if (!(depth === 1)) {
            return tsqueryUnresolved(unresolvedFlavor);
        }
        return { kind: "Value", value: input };
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export function aclitemUnresolved(flavor: number): AclitemValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function arrayUnresolved(flavor: number): ArrayValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function bitUnresolved(flavor: number): BitValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function boolUnresolved(flavor: number): BoolValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function byteaUnresolved(flavor: number): ByteaValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function cidUnresolved(flavor: number): CidValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function compositeUnresolved(flavor: number): CompositeValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function int2Unresolved(flavor: number): Int2Value {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function internalCharUnresolved(flavor: number): InternalCharValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function jsonbUnresolved(flavor: number): JsonbValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function jsonpathUnresolved(flavor: number): JsonpathValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function jsonUnresolved(flavor: number): JsonValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function multirangeUnresolved(flavor: number): MultirangeValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function numericUnresolved(flavor: number): NumericValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function oidUnresolved(flavor: number): OidValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function pathUnresolved(flavor: number): PathValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function polygonUnresolved(flavor: number): PolygonValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function rangeUnresolved(flavor: number): RangeValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function snapshotUnresolved(flavor: number): SnapshotValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function textUnresolved(flavor: number): TextValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function tidUnresolved(flavor: number): TidValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function timetzUnresolved(flavor: number): TimetzValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function timeUnresolved(flavor: number): TimeValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function tsqueryUnresolved(flavor: number): TsqueryValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function tsvectorUnresolved(flavor: number): TsvectorValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function xidUnresolved(flavor: number): XidValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function xmlUnresolved(flavor: number): XmlValue {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function arrayElementUnresolved(flavor: number): ArrayElement {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function checkUnresolved(flavor: number): CheckOutcome {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 1) {
        return { kind: "Unknown" };
    }
    return { kind: "Unimplemented" };
}
export function resolutionContext(flavor: number): number {
    flavor = langruntime.checkedI32(flavor);
    if (flavor === 2) {
        return 2;
    }
    return 1;
}
export interface NumericLayout {
    valid: boolean;
    special: number;
    sign: number;
    weight: number;
    first: number;
    end: number;
}
export function copyNumericLayout(value: NumericLayout): NumericLayout {
    return { valid: langruntime.checkedBool(value.valid), special: langruntime.checkedI32(value.special), sign: langruntime.checkedI32(value.sign), weight: langruntime.checkedI32(value.weight), first: langruntime.checkedIndex(value.first), end: langruntime.checkedIndex(value.end) };
}
function invalidNumericParts(): NumericLayout {
    return { valid: false, special: 1, sign: 0, weight: 0, first: 0, end: 0 };
}
export function numericSpace(value: string): boolean {
    value = langruntime.checkedChar(value);
    return value === " " || value === "\t" || value === "\n" || value === "\r" || value === "\v" || value === "\f";
}
function numericDigit(value: string): number {
    value = langruntime.checkedChar(value);
    if (value === "0") {
        return 0;
    }
    if (value === "1") {
        return 1;
    }
    if (value === "2") {
        return 2;
    }
    if (value === "3") {
        return 3;
    }
    if (value === "4") {
        return 4;
    }
    if (value === "5") {
        return 5;
    }
    if (value === "6") {
        return 6;
    }
    if (value === "7") {
        return 7;
    }
    if (value === "8") {
        return 8;
    }
    if (value === "9") {
        return 9;
    }
    return langruntime.checkedSignedNegate(1);
}
export function numericParts(value: string): NumericLayout {
    value = langruntime.checkedString(value);
    const chars = langruntime.textView(value);
    if (chars.length > 1000000) {
        return invalidNumericParts();
    }
    let begin: number = 0;
    let end: number = chars.length;
    while (begin < end && numericSpace(langruntime.indexView(chars, langruntime.checkedIndex(begin)))) {
        begin = langruntime.checkedAdd(begin, 1);
    }
    while (end > begin && numericSpace(langruntime.indexView(chars, langruntime.checkedIndex(langruntime.checkedSubtract(end, 1))))) {
        end = langruntime.checkedIndex(langruntime.checkedSubtract(end, 1));
    }
    if (begin === end) {
        return invalidNumericParts();
    }
    let index: number = begin;
    let sign: number = 1;
    if (langruntime.indexView(chars, langruntime.checkedIndex(index)) === "-") {
        sign = langruntime.checkedI32(langruntime.checkedSignedNegate(1));
        index = langruntime.checkedAdd(index, 1);
    }
    else if (langruntime.indexView(chars, langruntime.checkedIndex(index)) === "+") {
        index = langruntime.checkedAdd(index, 1);
    }
    if (index === end) {
        return invalidNumericParts();
    }
    if (langruntime.checkedSubtract(end, begin) === 3 && langruntime.asciiLowercase(langruntime.indexView(chars, langruntime.checkedIndex(begin))) === "n" && langruntime.asciiLowercase(langruntime.indexView(chars, langruntime.checkedIndex(langruntime.checkedAdd(begin, 1)))) === "a" && langruntime.asciiLowercase(langruntime.indexView(chars, langruntime.checkedIndex(langruntime.checkedAdd(begin, 2)))) === "n") {
        return { valid: true, special: 3, sign: 0, weight: 0, first: 0, end: 0 };
    }
    if ((langruntime.checkedSubtract(end, index) === 3 || langruntime.checkedSubtract(end, index) === 8) && langruntime.asciiLowercase(langruntime.indexView(chars, langruntime.checkedIndex(index))) === "i" && langruntime.asciiLowercase(langruntime.indexView(chars, langruntime.checkedIndex(langruntime.checkedAdd(index, 1)))) === "n" && langruntime.asciiLowercase(langruntime.indexView(chars, langruntime.checkedIndex(langruntime.checkedAdd(index, 2)))) === "f") {
        if (langruntime.checkedSubtract(end, index) === 8 && (!(langruntime.asciiLowercase(langruntime.indexView(chars, langruntime.checkedIndex(langruntime.checkedAdd(index, 3)))) === "i") || !(langruntime.asciiLowercase(langruntime.indexView(chars, langruntime.checkedIndex(langruntime.checkedAdd(index, 4)))) === "n") || !(langruntime.asciiLowercase(langruntime.indexView(chars, langruntime.checkedIndex(langruntime.checkedAdd(index, 5)))) === "i") || !(langruntime.asciiLowercase(langruntime.indexView(chars, langruntime.checkedIndex(langruntime.checkedAdd(index, 6)))) === "t") || !(langruntime.asciiLowercase(langruntime.indexView(chars, langruntime.checkedIndex(langruntime.checkedAdd(index, 7)))) === "y"))) {
            return invalidNumericParts();
        }
        let special: number = 2;
        if (sign < 0) {
            special = langruntime.checkedI32(0);
        }
        return { valid: true, special: special, sign: 0, weight: 0, first: 0, end: 0 };
    }
    let point: boolean = false;
    let digits: number = 0;
    let before: number = 0;
    let fractional: number = 0;
    let first: number = end;
    let last: number = 0;
    let leading: number = 0;
    while (index < end) {
        const digit: number = numericDigit(langruntime.indexView(chars, langruntime.checkedIndex(index)));
        if (digit >= 0) {
            if (first === end && digit === 0) {
                leading = langruntime.checkedI32(langruntime.checkedSignedAdd(leading, 1));
            }
            if (!(digit === 0)) {
                if (first === end) {
                    first = langruntime.checkedIndex(index);
                }
                last = langruntime.checkedIndex(langruntime.checkedAdd(index, 1));
            }
            digits = langruntime.checkedI32(langruntime.checkedSignedAdd(digits, 1));
            if (point) {
                fractional = langruntime.checkedI32(langruntime.checkedSignedAdd(fractional, 1));
            }
            else {
                before = langruntime.checkedI32(langruntime.checkedSignedAdd(before, 1));
            }
            index = langruntime.checkedAdd(index, 1);
        }
        else if (langruntime.indexView(chars, langruntime.checkedIndex(index)) === ".") {
            if (point) {
                return invalidNumericParts();
            }
            point = langruntime.checkedBool(true);
            index = langruntime.checkedAdd(index, 1);
            if (index < end && langruntime.indexView(chars, langruntime.checkedIndex(index)) === "_") {
                return invalidNumericParts();
            }
        }
        else if (langruntime.indexView(chars, langruntime.checkedIndex(index)) === "_") {
            if (index === begin || numericDigit(langruntime.indexView(chars, langruntime.checkedIndex(langruntime.checkedSubtract(index, 1)))) < 0 || langruntime.checkedAdd(index, 1) === end || numericDigit(langruntime.indexView(chars, langruntime.checkedIndex(langruntime.checkedAdd(index, 1)))) < 0) {
                return invalidNumericParts();
            }
            index = langruntime.checkedAdd(index, 1);
        }
        else {
            break;
        }
    }
    if (digits === 0) {
        return invalidNumericParts();
    }
    let exponent: number = 0;
    if (index < end && (langruntime.indexView(chars, langruntime.checkedIndex(index)) === "e" || langruntime.indexView(chars, langruntime.checkedIndex(index)) === "E")) {
        index = langruntime.checkedAdd(index, 1);
        let negative: boolean = false;
        if (index < end && langruntime.indexView(chars, langruntime.checkedIndex(index)) === "-") {
            negative = langruntime.checkedBool(true);
            index = langruntime.checkedAdd(index, 1);
        }
        else if (index < end && langruntime.indexView(chars, langruntime.checkedIndex(index)) === "+") {
            index = langruntime.checkedAdd(index, 1);
        }
        const start: number = index;
        if (index === end || numericDigit(langruntime.indexView(chars, langruntime.checkedIndex(index))) < 0) {
            return invalidNumericParts();
        }
        while (index < end) {
            const digit: number = numericDigit(langruntime.indexView(chars, langruntime.checkedIndex(index)));
            if (digit >= 0) {
                if (exponent > 107374182 || (exponent === 107374182 && digit > 3)) {
                    return invalidNumericParts();
                }
                exponent = langruntime.checkedI32(langruntime.checkedSignedAdd(langruntime.checkedSignedMultiply(exponent, 10), digit));
                index = langruntime.checkedAdd(index, 1);
            }
            else if (langruntime.indexView(chars, langruntime.checkedIndex(index)) === "_") {
                if (index === start || numericDigit(langruntime.indexView(chars, langruntime.checkedIndex(langruntime.checkedSubtract(index, 1)))) < 0 || langruntime.checkedAdd(index, 1) === end || numericDigit(langruntime.indexView(chars, langruntime.checkedIndex(langruntime.checkedAdd(index, 1)))) < 0) {
                    return invalidNumericParts();
                }
                index = langruntime.checkedAdd(index, 1);
            }
            else {
                break;
            }
        }
        if (negative) {
            exponent = langruntime.checkedI32(langruntime.checkedSignedSubtract(0, exponent));
        }
    }
    if (!(index === end) || langruntime.checkedSignedSubtract(fractional, exponent) > 16383) {
        return invalidNumericParts();
    }
    const weight: number = langruntime.checkedSignedAdd(langruntime.checkedSignedSubtract(langruntime.checkedSignedSubtract(before, leading), 1), exponent);
    if (first === end) {
        return { valid: true, special: 1, sign: 0, weight: 0, first: 0, end: 0 };
    }
    if (weight > 131071 || weight < langruntime.checkedSignedNegate(131072)) {
        return invalidNumericParts();
    }
    return { valid: true, special: 1, sign: sign, weight: weight, first: first, end: last };
}
export const numericSignPinf = 2;
export const numericSignNinf = 4;
export const numericSignNan = 3;
export interface NumericVar {
    readonly sign: number;
    readonly weight: number;
    readonly dscale: number;
    readonly digits: number[];
}
export function copyNumericVar(value: NumericVar): NumericVar {
    return { sign: langruntime.checkedI32(value.sign), weight: langruntime.checkedI32(value.weight), dscale: langruntime.checkedI32(value.dscale), digits: langruntime.checkedIndices(value.digits) };
}
export function numericVarSpecial(sign: number): NumericVar {
    sign = langruntime.checkedI32(sign);
    const digits: number[] = [];
    return { sign: sign, weight: 0, dscale: 0, digits: digits };
}
export function numericText(value: NumericVar): string {
    value = copyNumericVar(value);
    if (value.sign === numericSignNan) {
        return "NaN";
    }
    if (value.sign === numericSignPinf) {
        return "Infinity";
    }
    if (value.sign === numericSignNinf) {
        return "-Infinity";
    }
    const output = langruntime.textBuffer("");
    if (value.sign < 0) {
        langruntime.bufferAppend(output, langruntime.checkedChar("-"));
    }
    const count: number = langruntime.checkedI32(langruntime.checkedIndex(value.digits.length));
    if (value.weight < 0) {
        langruntime.bufferAppend(output, langruntime.checkedChar("0"));
    }
    else {
        let d: number = 0;
        while (d <= value.weight) {
            let dig: number = 0;
            if (d < count) {
                dig = langruntime.checkedI32(langruntime.checkedI32(langruntime.checkedIndex(langruntime.indexNumber(value.digits, langruntime.checkedIndex(langruntime.indexFromI32(d, 0))))));
            }
            let putit: boolean = d > 0;
            let place: number = 1000;
            while (place > 1) {
                const d1: number = langruntime.checkedSignedDivide(dig, place);
                dig = langruntime.checkedI32(langruntime.checkedSignedSubtract(dig, langruntime.checkedSignedMultiply(d1, place)));
                if (d1 > 0) {
                    putit = langruntime.checkedBool(true);
                }
                if (putit) {
                    langruntime.bufferAppend(output, langruntime.checkedChar(langruntime.characterFromI32((langruntime.checkedSignedAdd(d1, 48)), "0")));
                }
                place = langruntime.checkedI32(langruntime.checkedSignedDivide(place, 10));
            }
            langruntime.bufferAppend(output, langruntime.checkedChar(langruntime.characterFromI32((langruntime.checkedSignedAdd(dig, 48)), "0")));
            d = langruntime.checkedI32(langruntime.checkedSignedAdd(d, 1));
        }
    }
    if (value.dscale > 0) {
        langruntime.bufferAppend(output, langruntime.checkedChar("."));
        let written: number = 0;
        let d: number = langruntime.checkedSignedAdd(value.weight, 1);
        while (written < value.dscale) {
            let dig: number = 0;
            if (d >= 0 && d < count) {
                dig = langruntime.checkedI32(langruntime.checkedI32(langruntime.checkedIndex(langruntime.indexNumber(value.digits, langruntime.checkedIndex(langruntime.indexFromI32(d, 0))))));
            }
            let place: number = 1000;
            while (place > 0 && written < value.dscale) {
                const d1: number = langruntime.checkedSignedDivide(dig, place);
                dig = langruntime.checkedI32(langruntime.checkedSignedSubtract(dig, langruntime.checkedSignedMultiply(d1, place)));
                langruntime.bufferAppend(output, langruntime.checkedChar(langruntime.characterFromI32((langruntime.checkedSignedAdd(d1, 48)), "0")));
                written = langruntime.checkedI32(langruntime.checkedSignedAdd(written, 1));
                place = langruntime.checkedI32(langruntime.checkedSignedDivide(place, 10));
            }
            d = langruntime.checkedI32(langruntime.checkedSignedAdd(d, 1));
        }
    }
    return langruntime.bufferedText(output);
}
export function networkAddressWord(address: NetworkAddress, index: number): number {
    index = langruntime.checkedIndex(index);
    if (index === 0) {
        return address.word0;
    }
    if (index === 1) {
        return address.word1;
    }
    if (index === 2) {
        return address.word2;
    }
    if (index === 3) {
        return address.word3;
    }
    if (index === 4) {
        return address.word4;
    }
    if (index === 5) {
        return address.word5;
    }
    if (index === 6) {
        return address.word6;
    }
    return address.word7;
}
export function networkCidrHostBitsZero(address: NetworkAddress): boolean {
    let remaining: number = address.prefix;
    let wordIndex: number = 0;
    let wordCount: number = 8;
    if (address.family === 4) {
        wordCount = langruntime.checkedIndex(2);
    }
    else if (!(address.family === 6)) {
        return false;
    }
    if (remaining < 0 || remaining > langruntime.checkedSignedMultiply((langruntime.checkedI32(langruntime.checkedIndex(wordCount))), 16)) {
        return false;
    }
    while (wordIndex < wordCount) {
        let bits: number = remaining;
        if (bits > 16) {
            bits = langruntime.checkedI32(16);
        }
        remaining = langruntime.checkedI32(langruntime.checkedSignedSubtract(remaining, bits));
        let divisor: number = 1;
        let padding: number = langruntime.checkedSignedSubtract(16, bits);
        while (padding > 0) {
            divisor = langruntime.checkedI32(langruntime.checkedSignedMultiply(divisor, 2));
            padding = langruntime.checkedI32(langruntime.checkedSignedSubtract(padding, 1));
        }
        if (!(langruntime.checkedSignedRemainder(networkAddressWord(address, wordIndex), divisor) === 0)) {
            return false;
        }
        wordIndex = langruntime.checkedAdd(wordIndex, 1);
    }
    return true;
}
interface JsonSyntaxSource {
    characters: langruntime.Characters;
}
interface JsonSyntaxToken {
    kind: number;
    end: number;
}
function copyJsonSyntaxToken(value: JsonSyntaxToken): JsonSyntaxToken {
    return { kind: langruntime.checkedI32(value.kind), end: langruntime.checkedIndex(value.end) };
}
interface JsonSyntaxFrame {
    state: number;
}
function copyJsonSyntaxFrame(value: JsonSyntaxFrame): JsonSyntaxFrame {
    return { state: langruntime.checkedI32(value.state) };
}
export interface JsonSyntaxLayout {
    valid: boolean;
    kind: number;
    maxDepth: number;
}
export function copyJsonSyntaxLayout(value: JsonSyntaxLayout): JsonSyntaxLayout {
    return { valid: langruntime.checkedBool(value.valid), kind: langruntime.checkedI32(value.kind), maxDepth: langruntime.checkedIndex(value.maxDepth) };
}
const jsonSyntaxInvalid = 12;
const jsonSyntaxEnd = 0;
const jsonSyntaxString = 1;
const jsonSyntaxNumber = 2;
const jsonSyntaxTrue = 3;
const jsonSyntaxFalse = 4;
const jsonSyntaxNull = 5;
const jsonSyntaxObjectStart = 6;
const jsonSyntaxObjectEnd = 7;
const jsonSyntaxArrayStart = 8;
const jsonSyntaxArrayEnd = 9;
const jsonSyntaxColon = 10;
const jsonSyntaxComma = 11;
const jsonSyntaxRootValue = 0;
const jsonSyntaxRootEnd = 1;
const jsonSyntaxArrayFirst = 2;
const jsonSyntaxArrayNext = 3;
const jsonSyntaxArrayValue = 4;
const jsonSyntaxObjectFirst = 5;
const jsonSyntaxObjectColon = 6;
const jsonSyntaxObjectValue = 7;
const jsonSyntaxObjectNext = 8;
const jsonSyntaxObjectKey = 9;
function jsonSyntaxSpace(character: string): boolean {
    character = langruntime.checkedChar(character);
    return character === " " || character === "\t" || character === "\n" || character === "\r";
}
function jsonSyntaxDigit(character: string): boolean {
    character = langruntime.checkedChar(character);
    const code: number = langruntime.checkedChar(character).codePointAt(0)!;
    return code >= 48 && code <= 57;
}
function jsonSyntaxAlphanumeric(character: string): boolean {
    character = langruntime.checkedChar(character);
    const code: number = langruntime.checkedChar(character).codePointAt(0)!;
    return jsonSyntaxDigit(character) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code >= 128 || character === "_";
}
function jsonSyntaxHex(character: string): boolean {
    character = langruntime.checkedChar(character);
    const code: number = langruntime.checkedChar(character).codePointAt(0)!;
    return (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
}
function jsonSyntaxBadToken(end: number): JsonSyntaxToken {
    end = langruntime.checkedIndex(end);
    return { kind: jsonSyntaxInvalid, end: end };
}
function jsonSyntaxReadString(source: JsonSyntaxSource, begin: number): JsonSyntaxToken {
    begin = langruntime.checkedIndex(begin);
    let position: number = langruntime.checkedAdd(begin, 1);
    while (position < source.characters.length) {
        const character: string = langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position));
        position = langruntime.checkedAdd(position, 1);
        if (character === "\"") {
            return { kind: jsonSyntaxString, end: position };
        }
        const code: number = langruntime.checkedChar(character).codePointAt(0)!;
        if (code < 32) {
            return jsonSyntaxBadToken(position);
        }
        if (character === "\\") {
            if (position >= source.characters.length) {
                return jsonSyntaxBadToken(position);
            }
            const escape: string = langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position));
            position = langruntime.checkedAdd(position, 1);
            if (escape === "u") {
                let digit: number = 0;
                while (digit < 4) {
                    if (position >= source.characters.length || jsonSyntaxHex(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position))) === false) {
                        return jsonSyntaxBadToken(position);
                    }
                    position = langruntime.checkedAdd(position, 1);
                    digit = langruntime.checkedAdd(digit, 1);
                }
            }
            else if (!(escape === "\"") && !(escape === "\\") && !(escape === "/") && !(escape === "b") && !(escape === "f") && !(escape === "n") && !(escape === "r") && !(escape === "t")) {
                return jsonSyntaxBadToken(position);
            }
        }
    }
    return jsonSyntaxBadToken(position);
}
function jsonSyntaxReadNumber(source: JsonSyntaxSource, begin: number): JsonSyntaxToken {
    begin = langruntime.checkedIndex(begin);
    let position: number = begin;
    if (langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)) === "-") {
        position = langruntime.checkedAdd(position, 1);
    }
    if (position >= source.characters.length || jsonSyntaxDigit(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position))) === false) {
        return jsonSyntaxBadToken(position);
    }
    if (langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)) === "0") {
        position = langruntime.checkedAdd(position, 1);
    }
    else {
        while (position < source.characters.length && jsonSyntaxDigit(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)))) {
            position = langruntime.checkedAdd(position, 1);
        }
    }
    if (position < source.characters.length && langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)) === ".") {
        position = langruntime.checkedAdd(position, 1);
        const first: number = position;
        while (position < source.characters.length && jsonSyntaxDigit(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)))) {
            position = langruntime.checkedAdd(position, 1);
        }
        if (position === first) {
            return jsonSyntaxBadToken(position);
        }
    }
    if (position < source.characters.length && (langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)) === "e" || langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)) === "E")) {
        position = langruntime.checkedAdd(position, 1);
        if (position < source.characters.length && (langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)) === "+" || langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)) === "-")) {
            position = langruntime.checkedAdd(position, 1);
        }
        const first: number = position;
        while (position < source.characters.length && jsonSyntaxDigit(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)))) {
            position = langruntime.checkedAdd(position, 1);
        }
        if (position === first) {
            return jsonSyntaxBadToken(position);
        }
    }
    if (position < source.characters.length && jsonSyntaxAlphanumeric(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)))) {
        return jsonSyntaxBadToken(position);
    }
    return { kind: jsonSyntaxNumber, end: position };
}
function jsonSyntaxKeyword(source: JsonSyntaxSource, begin: number, word: string, kind: number): JsonSyntaxToken {
    begin = langruntime.checkedIndex(begin);
    word = langruntime.checkedString(word);
    kind = langruntime.checkedI32(kind);
    const expected = langruntime.textView(word);
    let index: number = 0;
    let position: number = begin;
    while (index < expected.length) {
        if (position >= source.characters.length || !(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)) === langruntime.indexView(expected, langruntime.checkedIndex(index)))) {
            return jsonSyntaxBadToken(position);
        }
        position = langruntime.checkedAdd(position, 1);
        index = langruntime.checkedAdd(index, 1);
    }
    if (position < source.characters.length && jsonSyntaxAlphanumeric(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)))) {
        return jsonSyntaxBadToken(position);
    }
    return { kind: kind, end: position };
}
function jsonSyntaxReadToken(source: JsonSyntaxSource, begin: number): JsonSyntaxToken {
    begin = langruntime.checkedIndex(begin);
    let position: number = begin;
    while (position < source.characters.length && jsonSyntaxSpace(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)))) {
        position = langruntime.checkedAdd(position, 1);
    }
    if (position === source.characters.length) {
        return { kind: jsonSyntaxEnd, end: position };
    }
    const character: string = langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position));
    if (character === "\"") {
        return jsonSyntaxReadString(source, position);
    }
    if (character === "-" || jsonSyntaxDigit(character)) {
        return jsonSyntaxReadNumber(source, position);
    }
    if (character === "t") {
        return jsonSyntaxKeyword(source, position, "true", jsonSyntaxTrue);
    }
    if (character === "f") {
        return jsonSyntaxKeyword(source, position, "false", jsonSyntaxFalse);
    }
    if (character === "n") {
        return jsonSyntaxKeyword(source, position, "null", jsonSyntaxNull);
    }
    let kind: number = jsonSyntaxInvalid;
    if (character === "{") {
        kind = langruntime.checkedI32(jsonSyntaxObjectStart);
    }
    else if (character === "}") {
        kind = langruntime.checkedI32(jsonSyntaxObjectEnd);
    }
    else if (character === "[") {
        kind = langruntime.checkedI32(jsonSyntaxArrayStart);
    }
    else if (character === "]") {
        kind = langruntime.checkedI32(jsonSyntaxArrayEnd);
    }
    else if (character === ":") {
        kind = langruntime.checkedI32(jsonSyntaxColon);
    }
    else if (character === ",") {
        kind = langruntime.checkedI32(jsonSyntaxComma);
    }
    return { kind: kind, end: langruntime.checkedAdd(position, 1) };
}
function jsonSyntaxRootKind(token: number): number {
    token = langruntime.checkedI32(token);
    if (token === jsonSyntaxNull) {
        return 0;
    }
    if (token === jsonSyntaxFalse) {
        return 1;
    }
    if (token === jsonSyntaxTrue) {
        return 2;
    }
    if (token === jsonSyntaxNumber) {
        return 3;
    }
    if (token === jsonSyntaxString) {
        return 4;
    }
    if (token === jsonSyntaxArrayStart) {
        return 5;
    }
    if (token === jsonSyntaxObjectStart) {
        return 6;
    }
    return langruntime.checkedSignedNegate(1);
}
function jsonSyntaxInvalidLayout(depth: number): JsonSyntaxLayout {
    depth = langruntime.checkedIndex(depth);
    return { valid: false, kind: langruntime.checkedSignedNegate(1), maxDepth: depth };
}
interface JsonSyntaxTransition {
    state: number;
    action: number;
}
function copyJsonSyntaxTransition(value: JsonSyntaxTransition): JsonSyntaxTransition {
    return { state: langruntime.checkedI32(value.state), action: langruntime.checkedI32(value.action) };
}
const jsonSyntaxReject = 7;
const jsonSyntaxContinue = 0;
const jsonSyntaxFinish = 1;
const jsonSyntaxClose = 2;
const jsonSyntaxKey = 3;
const jsonSyntaxValue = 4;
const jsonSyntaxOpenArray = 5;
const jsonSyntaxOpenObject = 6;
function jsonSyntaxStep(state: number, token: number): JsonSyntaxTransition {
    state = langruntime.checkedI32(state);
    token = langruntime.checkedI32(token);
    let next: number = state;
    let action: number = jsonSyntaxReject;
    if (state === jsonSyntaxRootEnd) {
        if (token === jsonSyntaxEnd) {
            action = langruntime.checkedI32(jsonSyntaxFinish);
        }
    }
    else if (state === jsonSyntaxArrayNext || state === jsonSyntaxObjectNext) {
        let close: number = jsonSyntaxArrayEnd;
        let continuation: number = jsonSyntaxArrayValue;
        if (state === jsonSyntaxObjectNext) {
            close = langruntime.checkedI32(jsonSyntaxObjectEnd);
            continuation = langruntime.checkedI32(jsonSyntaxObjectKey);
        }
        if (token === close) {
            action = langruntime.checkedI32(jsonSyntaxClose);
        }
        else if (token === jsonSyntaxComma) {
            next = langruntime.checkedI32(continuation);
            action = langruntime.checkedI32(jsonSyntaxContinue);
        }
    }
    else if (state === jsonSyntaxObjectColon) {
        if (token === jsonSyntaxColon) {
            next = langruntime.checkedI32(jsonSyntaxObjectValue);
            action = langruntime.checkedI32(jsonSyntaxContinue);
        }
    }
    else if (state === jsonSyntaxObjectFirst || state === jsonSyntaxObjectKey) {
        if (state === jsonSyntaxObjectFirst && token === jsonSyntaxObjectEnd) {
            action = langruntime.checkedI32(jsonSyntaxClose);
        }
        else if (token === jsonSyntaxString) {
            next = langruntime.checkedI32(jsonSyntaxObjectColon);
            action = langruntime.checkedI32(jsonSyntaxKey);
        }
    }
    else if (state === jsonSyntaxArrayFirst && token === jsonSyntaxArrayEnd) {
        action = langruntime.checkedI32(jsonSyntaxClose);
    }
    else if (jsonSyntaxRootKind(token) >= 0) {
        action = langruntime.checkedI32(jsonSyntaxValue);
        if (token === jsonSyntaxArrayStart) {
            action = langruntime.checkedI32(jsonSyntaxOpenArray);
        }
        else if (token === jsonSyntaxObjectStart) {
            action = langruntime.checkedI32(jsonSyntaxOpenObject);
        }
        next = langruntime.checkedI32(jsonSyntaxArrayNext);
        if (state === jsonSyntaxRootValue) {
            next = langruntime.checkedI32(jsonSyntaxRootEnd);
        }
        else if (state === jsonSyntaxObjectValue) {
            next = langruntime.checkedI32(jsonSyntaxObjectNext);
        }
    }
    return { state: next, action: action };
}
export function jsonSyntaxScan(value: string): JsonSyntaxLayout {
    value = langruntime.checkedString(value);
    const source: JsonSyntaxSource = { characters: langruntime.textView(value) };
    let frames: JsonSyntaxFrame[] = [];
    langruntime.pushStruct(frames, { state: jsonSyntaxRootValue }, copyJsonSyntaxFrame);
    let depth: number = 1;
    let maximum: number = 0;
    let position: number = 0;
    let rootKind: number = langruntime.checkedSignedNegate(1);
    while (depth > 0) {
        const token: JsonSyntaxToken = copyJsonSyntaxToken(jsonSyntaxReadToken(source, position));
        if (token.kind === jsonSyntaxInvalid) {
            return jsonSyntaxInvalidLayout(maximum);
        }
        const frame: number = langruntime.checkedSubtract(depth, 1);
        const state: number = langruntime.indexStruct(frames, langruntime.checkedIndex(frame), copyJsonSyntaxFrame).state;
        const transition: JsonSyntaxTransition = copyJsonSyntaxTransition(jsonSyntaxStep(state, token.kind));
        if (transition.action === jsonSyntaxReject) {
            return jsonSyntaxInvalidLayout(maximum);
        }
        if (transition.action === jsonSyntaxFinish) {
            return { valid: true, kind: rootKind, maxDepth: maximum };
        }
        if (transition.action === jsonSyntaxClose) {
            depth = langruntime.checkedIndex(langruntime.checkedSubtract(depth, 1));
        }
        else {
            frames[langruntime.checkedIndexIn(frames, frame)] = copyJsonSyntaxFrame({ state: transition.state });
            if (state === jsonSyntaxRootValue) {
                rootKind = langruntime.checkedI32(jsonSyntaxRootKind(token.kind));
            }
            if (transition.action === jsonSyntaxOpenArray || transition.action === jsonSyntaxOpenObject) {
                let child: number = jsonSyntaxArrayFirst;
                if (transition.action === jsonSyntaxOpenObject) {
                    child = langruntime.checkedI32(jsonSyntaxObjectFirst);
                }
                if (depth > maximum) {
                    maximum = langruntime.checkedIndex(depth);
                }
                if (depth < frames.length) {
                    frames[langruntime.checkedIndexIn(frames, depth)] = copyJsonSyntaxFrame({ state: child });
                }
                else {
                    langruntime.pushStruct(frames, { state: child }, copyJsonSyntaxFrame);
                }
                depth = langruntime.checkedAdd(depth, 1);
            }
        }
        position = langruntime.checkedIndex(token.end);
    }
    return jsonSyntaxInvalidLayout(maximum);
}
interface JsonReadToken {
    start: number;
    end: number;
    kind: number;
    syntax: number;
}
function copyJsonReadToken(value: JsonReadToken): JsonReadToken {
    return { start: langruntime.checkedIndex(value.start), end: langruntime.checkedIndex(value.end), kind: langruntime.checkedI32(value.kind), syntax: langruntime.checkedI32(value.syntax) };
}
const jsonReadEnd = 0;
const jsonReadQuote = 1;
const jsonReadAtom = 2;
const jsonReadObjectOpen = 3;
const jsonReadObjectClose = 4;
const jsonReadArrayOpen = 5;
const jsonReadArrayClose = 6;
const jsonReadColon = 7;
const jsonReadComma = 8;
const jsonReadZero = 3484949;
const jsonReadInvalidText = 3484946;
function jsonReadNextToken(source: JsonSyntaxSource, begin: number): JsonReadToken {
    begin = langruntime.checkedIndex(begin);
    let start: number = begin;
    while (start < source.characters.length && jsonSyntaxSpace(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(start)))) {
        start = langruntime.checkedAdd(start, 1);
    }
    const token: JsonSyntaxToken = copyJsonSyntaxToken(jsonSyntaxReadToken(source, start));
    let kind: number = jsonReadAtom;
    if (token.kind === jsonSyntaxString) {
        kind = langruntime.checkedI32(jsonReadQuote);
    }
    else if (token.kind === jsonSyntaxObjectStart) {
        kind = langruntime.checkedI32(jsonReadObjectOpen);
    }
    else if (token.kind === jsonSyntaxObjectEnd) {
        kind = langruntime.checkedI32(jsonReadObjectClose);
    }
    else if (token.kind === jsonSyntaxArrayStart) {
        kind = langruntime.checkedI32(jsonReadArrayOpen);
    }
    else if (token.kind === jsonSyntaxArrayEnd) {
        kind = langruntime.checkedI32(jsonReadArrayClose);
    }
    else if (token.kind === jsonSyntaxColon) {
        kind = langruntime.checkedI32(jsonReadColon);
    }
    else if (token.kind === jsonSyntaxComma) {
        kind = langruntime.checkedI32(jsonReadComma);
    }
    else if (token.kind === jsonSyntaxEnd) {
        kind = langruntime.checkedI32(jsonReadEnd);
    }
    return { start: start, end: token.end, kind: kind, syntax: token.kind };
}
function jsonReadHex(character: string): number {
    character = langruntime.checkedChar(character);
    const code: number = langruntime.checkedChar(character).codePointAt(0)!;
    if (code >= 48 && code <= 57) {
        return langruntime.checkedSignedSubtract(code, 48);
    }
    if (code >= 65 && code <= 70) {
        return langruntime.checkedSignedSubtract(code, 55);
    }
    return langruntime.checkedSignedSubtract(code, 87);
}
function jsonReadDecodeStringContext(source: JsonSyntaxSource, token: JsonReadToken, utf8: boolean): TextValue {
    token = copyJsonReadToken(token);
    utf8 = langruntime.checkedBool(utf8);
    const unresolvedFlavor: number = 0;
    let position: number = langruntime.checkedAdd(token.start, 1);
    let high: number = langruntime.checkedSignedNegate(1);
    const output = langruntime.textBuffer("");
    while (position < source.characters.length) {
        const character: string = langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position));
        position = langruntime.checkedAdd(position, 1);
        if (character === "\"") {
            if (high >= 0) {
                return { kind: "Error", value: makeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json") };
            }
            return { kind: "Value", value: langruntime.bufferedText(output) };
        }
        if ((langruntime.checkedChar(character).codePointAt(0)!) < 32) {
            return { kind: "Error", value: makeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json") };
        }
        if (character === "\\") {
            if (position === source.characters.length) {
                return { kind: "Error", value: makeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json") };
            }
            const escape: string = langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position));
            position = langruntime.checkedAdd(position, 1);
            if (escape === "u") {
                let code: number = 0;
                let digit: number = 0;
                while (digit < 4) {
                    if (position === source.characters.length || jsonSyntaxHex(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position))) === false) {
                        return { kind: "Error", value: makeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json") };
                    }
                    code = langruntime.checkedI32(langruntime.checkedSignedAdd(langruntime.checkedSignedMultiply(code, 16), jsonReadHex(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)))));
                    position = langruntime.checkedAdd(position, 1);
                    digit = langruntime.checkedAdd(digit, 1);
                }
                if (code >= 55296 && code <= 56319) {
                    if (high >= 0) {
                        return { kind: "Error", value: makeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json") };
                    }
                    high = langruntime.checkedI32(code);
                }
                else {
                    if (code >= 56320 && code <= 57343) {
                        if (high < 0) {
                            return { kind: "Error", value: makeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json") };
                        }
                        code = langruntime.checkedI32(langruntime.checkedSignedSubtract(langruntime.checkedSignedAdd(langruntime.checkedSignedAdd(65536, langruntime.checkedSignedMultiply((langruntime.checkedSignedSubtract(high, 55296)), 1024)), code), 56320));
                        high = langruntime.checkedI32(langruntime.checkedSignedNegate(1));
                    }
                    if (high >= 0) {
                        return { kind: "Error", value: makeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json") };
                    }
                    if (code === 0) {
                        return { kind: "Error", value: makeSqlErrorMessage(jsonReadZero, "unsupported Unicode escape sequence") };
                    }
                    if (code > 127 && utf8 === false) {
                        return textUnresolved(resolutionContext(unresolvedFlavor));
                    }
                    langruntime.bufferAppend(output, langruntime.checkedChar(langruntime.characterFromI32(code, " ")));
                }
            }
            else {
                if (high >= 0) {
                    return { kind: "Error", value: makeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json") };
                }
                let decoded: string = escape;
                if (escape === "b") {
                    decoded = langruntime.checkedChar("\b");
                }
                else if (escape === "f") {
                    decoded = langruntime.checkedChar("\f");
                }
                else if (escape === "n") {
                    decoded = langruntime.checkedChar("\n");
                }
                else if (escape === "r") {
                    decoded = langruntime.checkedChar("\r");
                }
                else if (escape === "t") {
                    decoded = langruntime.checkedChar("\t");
                }
                else if (!(escape === "\"") && !(escape === "\\") && !(escape === "/")) {
                    return { kind: "Error", value: makeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json") };
                }
                langruntime.bufferAppend(output, langruntime.checkedChar(decoded));
            }
        }
        else {
            if (high >= 0) {
                return { kind: "Error", value: makeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json") };
            }
            langruntime.bufferAppend(output, langruntime.checkedChar(character));
        }
    }
    return { kind: "Error", value: makeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json") };
}
interface JsonbFrame {
    state: number;
    node: number;
    tail: number;
    keyStart: number;
    keyEnd: number;
}
function copyJsonbFrame(value: JsonbFrame): JsonbFrame {
    return { state: langruntime.checkedI32(value.state), node: langruntime.checkedIndex(value.node), tail: langruntime.checkedIndex(value.tail), keyStart: langruntime.checkedIndex(value.keyStart), keyEnd: langruntime.checkedIndex(value.keyEnd) };
}
interface JsonbCharacters {
    characters: langruntime.Characters;
}
const jsonbNumericRange = 3452547;
function jsonbNodeLink(node: JsonbNode, next: number): JsonbNode {
    next = langruntime.checkedIndex(next);
    return { kind: node.kind, child: node.child, next: next, keyStart: node.keyStart, keyEnd: node.keyEnd, textStart: node.textStart, textEnd: node.textEnd };
}
function jsonbNodeChild(node: JsonbNode, child: number): JsonbNode {
    child = langruntime.checkedIndex(child);
    return { kind: node.kind, child: child, next: node.next, keyStart: node.keyStart, keyEnd: node.keyEnd, textStart: node.textStart, textEnd: node.textEnd };
}
function jsonbScalarReady(source: JsonSyntaxSource, token: JsonReadToken, utf8: boolean): BoolValue {
    token = copyJsonReadToken(token);
    utf8 = langruntime.checkedBool(utf8);
    const unresolvedFlavor: number = 0;
    const following: JsonReadToken = copyJsonReadToken(jsonReadNextToken(source, token.end));
    if (following.start < source.characters.length && langruntime.indexCharacters(source.characters, langruntime.checkedIndex(following.start)) === "\"") {
        const decoded: TextValue = jsonReadDecodeStringContext(source, following, utf8);
        if (decoded.kind === "Error") {
            const error: SqlError = decoded.value;
            return { kind: "Error", value: error };
        }
        let conditionFlavor498: number = unresolvedFlavor;
        if (decoded.kind === "Unknown") {
            if (conditionFlavor498 < 1) {
                conditionFlavor498 = langruntime.checkedI32(1);
            }
        }
        if (decoded.kind === "Unimplemented") {
            conditionFlavor498 = langruntime.checkedI32(2);
        }
        if ((equalTextValue(decoded, { kind: "Unknown" }) || equalTextValue(decoded, { kind: "Unimplemented" })) || equalTextValue(decoded, { kind: "NonNull" })) {
            return boolUnresolved(conditionFlavor498);
        }
    }
    if (following.syntax === jsonSyntaxInvalid) {
        return { kind: "Error", value: makeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json") };
    }
    return { kind: "Value", value: true };
}
function jsonbNumberText(source: JsonSyntaxSource, token: JsonReadToken, utf8: boolean): TextValue {
    token = copyJsonReadToken(token);
    utf8 = langruntime.checkedBool(utf8);
    const unresolvedFlavor: number = 0;
    const ready: BoolValue = jsonbScalarReady(source, token, utf8);
    if (ready.kind === "Error") {
        const error: SqlError = ready.value;
        return { kind: "Error", value: error };
    }
    let conditionFlavor654: number = unresolvedFlavor;
    if (ready.kind === "Unknown") {
        if (conditionFlavor654 < 1) {
            conditionFlavor654 = langruntime.checkedI32(1);
        }
    }
    if (ready.kind === "Unimplemented") {
        conditionFlavor654 = langruntime.checkedI32(2);
    }
    if (equalBoolValue(ready, { kind: "Unknown" }) || equalBoolValue(ready, { kind: "Unimplemented" })) {
        return textUnresolved(conditionFlavor654);
    }
    let position: number = token.start;
    const negative: boolean = langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)) === "-";
    if (negative) {
        position = langruntime.checkedAdd(position, 1);
    }
    let digits: langruntime.CharacterVector = langruntime.ownedCharacters([]);
    let before: number = 0;
    let point: boolean = false;
    let first: number = langruntime.checkedSignedNegate(1);
    while (position < token.end && !(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)) === "e") && !(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)) === "E")) {
        const character: string = langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position));
        if (character === ".") {
            point = langruntime.checkedBool(true);
        }
        else {
            if (first < 0 && !(character === "0")) {
                first = langruntime.checkedI32(langruntime.checkedI32(langruntime.checkedIndex(digits.length)));
            }
            langruntime.pushCharacter(digits, character);
            if (point === false) {
                before = langruntime.checkedI32(langruntime.checkedSignedAdd(before, 1));
            }
        }
        position = langruntime.checkedAdd(position, 1);
    }
    let exponent: number = 0;
    if (position < token.end) {
        position = langruntime.checkedAdd(position, 1);
        let sign: number = 1;
        if (langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)) === "-") {
            sign = langruntime.checkedI32(langruntime.checkedSignedNegate(1));
            position = langruntime.checkedAdd(position, 1);
        }
        else if (langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)) === "+") {
            position = langruntime.checkedAdd(position, 1);
        }
        while (position < token.end) {
            const digit: number = langruntime.checkedSignedSubtract(langruntime.checkedChar(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position))).codePointAt(0)!, 48);
            if (exponent > 107374182 || (exponent === 107374182 && digit > 3)) {
                return { kind: "Error", value: makeSqlErrorMessage(jsonbNumericRange, "value overflows numeric format") };
            }
            exponent = langruntime.checkedI32(langruntime.checkedSignedAdd(langruntime.checkedSignedMultiply(exponent, 10), digit));
            position = langruntime.checkedAdd(position, 1);
        }
        exponent = langruntime.checkedI32(langruntime.checkedSignedMultiply(exponent, sign));
    }
    const count: number = langruntime.checkedI32(langruntime.checkedIndex(digits.length));
    let scale: bigint = langruntime.checkedI64Subtract(BigInt(langruntime.checkedI32((langruntime.checkedSignedSubtract(count, before)))), BigInt(langruntime.checkedI32(exponent)));
    if (scale < 0n) {
        scale = langruntime.checkedI64(0n);
    }
    const boundary: bigint = langruntime.checkedI64Add(BigInt(langruntime.checkedI32(before)), BigInt(langruntime.checkedI32(exponent)));
    const weight: bigint = langruntime.checkedI64Subtract(langruntime.checkedI64Subtract(boundary, BigInt(langruntime.checkedI32(first))), 1n);
    if (scale > 16383n || (first >= 0 && weight > 131071n)) {
        return { kind: "Error", value: makeSqlErrorMessage(jsonbNumericRange, "value overflows numeric format") };
    }
    const output = langruntime.textBuffer("");
    if (first >= 0 && negative) {
        langruntime.bufferAppend(output, langruntime.checkedChar("-"));
    }
    let place: bigint = 0n;
    if (first >= 0 && weight > 0n) {
        place = langruntime.checkedI64(weight);
    }
    while (place >= 0n) {
        const index: bigint = langruntime.checkedI64Subtract(langruntime.checkedI64Subtract(boundary, place), 1n);
        let digit: string = "0";
        if (first >= 0 && index >= 0n && index < BigInt(langruntime.checkedI32(count))) {
            digit = langruntime.checkedChar(langruntime.indexCharacters(digits, langruntime.checkedIndex(langruntime.indexFromI32(Number(BigInt.asIntN(32, langruntime.checkedI64(index))), 0))));
        }
        langruntime.bufferAppend(output, langruntime.checkedChar(digit));
        place = langruntime.checkedI64(langruntime.checkedI64Subtract(place, 1n));
    }
    if (scale > 0n) {
        langruntime.bufferAppend(output, langruntime.checkedChar("."));
    }
    let fraction: bigint = 0n;
    while (fraction < scale) {
        const index: bigint = langruntime.checkedI64Add(boundary, fraction);
        let digit: string = "0";
        if (first >= 0 && index >= 0n && index < BigInt(langruntime.checkedI32(count))) {
            digit = langruntime.checkedChar(langruntime.indexCharacters(digits, langruntime.checkedIndex(langruntime.indexFromI32(Number(BigInt.asIntN(32, langruntime.checkedI64(index))), 0))));
        }
        langruntime.bufferAppend(output, langruntime.checkedChar(digit));
        fraction = langruntime.checkedI64(langruntime.checkedI64Add(fraction, 1n));
    }
    const numeric: NumericLayout = copyNumericLayout(numericParts(langruntime.bufferedText(output)));
    if (numeric.valid === false) {
        return { kind: "Error", value: makeSqlErrorMessage(jsonbNumericRange, "value overflows numeric format") };
    }
    return { kind: "Value", value: langruntime.bufferedText(output) };
}
function jsonbKeyCompare(source: JsonbCharacters, left: JsonbNode, right: JsonbNode): number {
    const a: number = langruntime.checkedSubtract(left.keyEnd, left.keyStart);
    const b: number = langruntime.checkedSubtract(right.keyEnd, right.keyStart);
    if (a < b) {
        return langruntime.checkedSignedNegate(1);
    }
    if (a > b) {
        return 1;
    }
    let offset: number = 0;
    while (offset < a) {
        const x: number = langruntime.checkedChar(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(langruntime.checkedAdd(left.keyStart, offset)))).codePointAt(0)!;
        const y: number = langruntime.checkedChar(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(langruntime.checkedAdd(right.keyStart, offset)))).codePointAt(0)!;
        if (x < y) {
            return langruntime.checkedSignedNegate(1);
        }
        if (x > y) {
            return 1;
        }
        offset = langruntime.checkedAdd(offset, 1);
    }
    return 0;
}
function jsonbNormalizeObjects(input: JsonbPayload): JsonbPayload {
    input = copyJsonbPayload(input);
    const source: JsonbCharacters = { characters: input.characters };
    let nodes: JsonbNode[] = input.nodes;
    let index: number = 1;
    while (index < nodes.length) {
        const parent: JsonbNode = langruntime.indexStruct(nodes, langruntime.checkedIndex(index), copyJsonbNode);
        if (parent.kind === 6) {
            let entries: number[] = [];
            let scratch: number[] = [];
            let child: number = parent.child;
            while (child > 0) {
                langruntime.pushIndex(entries, child);
                langruntime.pushIndex(scratch, 0);
                child = langruntime.checkedIndex(langruntime.indexStruct(nodes, langruntime.checkedIndex(child), copyJsonbNode).next);
            }
            let width: number = 1;
            while (width < entries.length) {
                let begin: number = 0;
                while (begin < entries.length) {
                    let middle: number = langruntime.checkedAdd(begin, width);
                    if (middle > entries.length) {
                        middle = langruntime.checkedIndex(entries.length);
                    }
                    let end: number = langruntime.checkedAdd(middle, width);
                    if (end > entries.length) {
                        end = langruntime.checkedIndex(entries.length);
                    }
                    let a: number = begin;
                    let b: number = middle;
                    let out: number = begin;
                    while (out < end) {
                        let takeLeft: boolean = b === end;
                        if (a < middle && b < end) {
                            const comparison: number = jsonbKeyCompare(source, langruntime.indexStruct(nodes, langruntime.checkedIndex(langruntime.indexNumber(entries, langruntime.checkedIndex(a))), copyJsonbNode), langruntime.indexStruct(nodes, langruntime.checkedIndex(langruntime.indexNumber(entries, langruntime.checkedIndex(b))), copyJsonbNode));
                            takeLeft = langruntime.checkedBool(comparison < 0 || (comparison === 0 && langruntime.indexNumber(entries, langruntime.checkedIndex(a)) > langruntime.indexNumber(entries, langruntime.checkedIndex(b))));
                        }
                        if (a < middle && takeLeft) {
                            scratch[langruntime.checkedIndexIn(scratch, out)] = langruntime.checkedIndex(langruntime.indexNumber(entries, langruntime.checkedIndex(a)));
                            a = langruntime.checkedAdd(a, 1);
                        }
                        else {
                            scratch[langruntime.checkedIndexIn(scratch, out)] = langruntime.checkedIndex(langruntime.indexNumber(entries, langruntime.checkedIndex(b)));
                            b = langruntime.checkedAdd(b, 1);
                        }
                        out = langruntime.checkedAdd(out, 1);
                    }
                    begin = langruntime.checkedIndex(end);
                }
                let out: number = 0;
                while (out < entries.length) {
                    entries[langruntime.checkedIndexIn(entries, out)] = langruntime.checkedIndex(langruntime.indexNumber(scratch, langruntime.checkedIndex(out)));
                    out = langruntime.checkedAdd(out, 1);
                }
                width = langruntime.checkedIndex(langruntime.checkedAdd(width, width));
            }
            let first: number = 0;
            let last: number = 0;
            let out: number = 0;
            while (out < entries.length) {
                const current: number = langruntime.indexNumber(entries, langruntime.checkedIndex(out));
                if (last === 0 || !(jsonbKeyCompare(source, langruntime.indexStruct(nodes, langruntime.checkedIndex(last), copyJsonbNode), langruntime.indexStruct(nodes, langruntime.checkedIndex(current), copyJsonbNode)) === 0)) {
                    if (last === 0) {
                        first = langruntime.checkedIndex(current);
                    }
                    else {
                        nodes[langruntime.checkedIndexIn(nodes, last)] = jsonbNodeLink(langruntime.indexStruct(nodes, langruntime.checkedIndex(last), copyJsonbNode), current);
                    }
                    last = langruntime.checkedIndex(current);
                }
                out = langruntime.checkedAdd(out, 1);
            }
            if (last > 0) {
                nodes[langruntime.checkedIndexIn(nodes, last)] = jsonbNodeLink(langruntime.indexStruct(nodes, langruntime.checkedIndex(last), copyJsonbNode), 0);
            }
            nodes[langruntime.checkedIndexIn(nodes, index)] = jsonbNodeChild(parent, first);
        }
        index = langruntime.checkedAdd(index, 1);
    }
    return { characters: source.characters, nodes: nodes, root: input.root };
}
function jsonbParseTextContext(input: TextValue, admission: boolean, utf8: boolean): JsonbValue {
    admission = langruntime.checkedBool(admission);
    utf8 = langruntime.checkedBool(utf8);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "NonNull") {
        if (unresolvedFlavor < 1) {
            unresolvedFlavor = langruntime.checkedI32(1);
        }
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: string = langruntime.checkedString(input.value);
        const source: JsonSyntaxSource = { characters: langruntime.textView(value) };
        let characters: langruntime.CharacterVector = langruntime.ownedCharacters([]);
        let nodes: JsonbNode[] = [];
        langruntime.pushStruct(nodes, { kind: langruntime.checkedSignedNegate(1), child: 0, next: 0, keyStart: 0, keyEnd: 0, textStart: 0, textEnd: 0 }, copyJsonbNode);
        let frames: JsonbFrame[] = [];
        langruntime.pushStruct(frames, { state: jsonSyntaxRootValue, node: 0, tail: 0, keyStart: 0, keyEnd: 0 }, copyJsonbFrame);
        let depth: number = 1;
        let position: number = 0;
        let root: number = 0;
        while (depth > 0) {
            const token: JsonReadToken = copyJsonReadToken(jsonReadNextToken(source, position));
            let decoded: TextValue = { kind: "Null" };
            if (token.start < source.characters.length && langruntime.indexCharacters(source.characters, langruntime.checkedIndex(token.start)) === "\"") {
                decoded = jsonReadDecodeStringContext(source, token, utf8);
                if (decoded.kind === "Error") {
                    const error: SqlError = decoded.value;
                    return { kind: "Error", value: error };
                }
                let conditionFlavor31716: number = unresolvedFlavor;
                if (decoded.kind === "Unknown") {
                    if (conditionFlavor31716 < 1) {
                        conditionFlavor31716 = langruntime.checkedI32(1);
                    }
                }
                if (decoded.kind === "Unimplemented") {
                    conditionFlavor31716 = langruntime.checkedI32(2);
                }
                if ((equalTextValue(decoded, { kind: "Unknown" }) || equalTextValue(decoded, { kind: "Unimplemented" })) || equalTextValue(decoded, { kind: "NonNull" })) {
                    return jsonbUnresolved(conditionFlavor31716);
                }
            }
            if (token.syntax === jsonSyntaxInvalid) {
                return { kind: "Error", value: makeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json") };
            }
            const frame: JsonbFrame = copyJsonbFrame(langruntime.indexStruct(frames, langruntime.checkedIndex(langruntime.checkedSubtract(depth, 1)), copyJsonbFrame));
            if (admission && frame.state === jsonSyntaxObjectValue) {
                let low: bigint = 0n;
                let high: bigint = 0n;
                let key: number = frame.keyStart;
                while (key < frame.keyEnd) {
                    low = langruntime.checkedI64(langruntime.checkedI64Add(low, 1n));
                    high = langruntime.checkedI64(langruntime.checkedI64Add(high, 1n));
                    if (langruntime.checkedChar(langruntime.indexCharacters(characters, langruntime.checkedIndex(key))).codePointAt(0)! > 127) {
                        high = langruntime.checkedI64(langruntime.checkedI64Add(high, 3n));
                    }
                    key = langruntime.checkedAdd(key, 1);
                }
                const decision: BoolValue = jsonbStringStorageDecision(low, high);
                if (decision.kind === "Error") {
                    const error: SqlError = decision.value;
                    return { kind: "Error", value: error };
                }
                let conditionFlavor34116: number = unresolvedFlavor;
                if (decision.kind === "Unknown") {
                    if (conditionFlavor34116 < 1) {
                        conditionFlavor34116 = langruntime.checkedI32(1);
                    }
                }
                if (decision.kind === "Unimplemented") {
                    conditionFlavor34116 = langruntime.checkedI32(2);
                }
                if (equalBoolValue(decision, { kind: "Unknown" }) || equalBoolValue(decision, { kind: "Unimplemented" })) {
                    return jsonbUnresolved(conditionFlavor34116);
                }
            }
            const transition: JsonSyntaxTransition = copyJsonSyntaxTransition(jsonSyntaxStep(frame.state, token.syntax));
            if (transition.action === jsonSyntaxReject) {
                return { kind: "Error", value: makeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json") };
            }
            if (transition.action === jsonSyntaxFinish) {
                const payload: JsonbPayload = { characters: characters, nodes: nodes, root: root };
                const normalized: JsonbPayload = jsonbNormalizeObjects(payload);
                if (admission) {
                    const decision: BoolValue = jsonbStorageAdmission(normalized);
                    if (decision.kind === "Error") {
                        const error: SqlError = decision.value;
                        return { kind: "Error", value: error };
                    }
                    let conditionFlavor36120: number = unresolvedFlavor;
                    if (decision.kind === "Unknown") {
                        if (conditionFlavor36120 < 1) {
                            conditionFlavor36120 = langruntime.checkedI32(1);
                        }
                    }
                    if (decision.kind === "Unimplemented") {
                        conditionFlavor36120 = langruntime.checkedI32(2);
                    }
                    if (equalBoolValue(decision, { kind: "Unknown" }) || equalBoolValue(decision, { kind: "Unimplemented" })) {
                        return jsonbUnresolved(conditionFlavor36120);
                    }
                }
                return { kind: "Value", value: normalized };
            }
            let keyStart: number = frame.keyStart;
            let keyEnd: number = frame.keyEnd;
            let tail: number = frame.tail;
            if (transition.action === jsonSyntaxClose) {
                depth = langruntime.checkedIndex(langruntime.checkedSubtract(depth, 1));
            }
            else {
                if (transition.action === jsonSyntaxKey) {
                    keyStart = langruntime.checkedIndex(characters.length);
                    if (decoded.kind === "Value") {
                        const key: string = langruntime.checkedString(decoded.value);
                        const content = langruntime.textView(key);
                        let i: number = 0;
                        while (i < content.length) {
                            langruntime.pushCharacter(characters, langruntime.indexView(content, langruntime.checkedIndex(i)));
                            i = langruntime.checkedAdd(i, 1);
                        }
                    }
                    keyEnd = langruntime.checkedIndex(characters.length);
                }
                else if (transition.action === jsonSyntaxValue || transition.action === jsonSyntaxOpenArray || transition.action === jsonSyntaxOpenObject) {
                    if (token.syntax === jsonSyntaxNumber) {
                        decoded = jsonbNumberText(source, token, utf8);
                        if (decoded.kind === "Error") {
                            const error: SqlError = decoded.value;
                            return { kind: "Error", value: error };
                        }
                        let conditionFlavor39324: number = unresolvedFlavor;
                        if (decoded.kind === "Unknown") {
                            if (conditionFlavor39324 < 1) {
                                conditionFlavor39324 = langruntime.checkedI32(1);
                            }
                        }
                        if (decoded.kind === "Unimplemented") {
                            conditionFlavor39324 = langruntime.checkedI32(2);
                        }
                        if ((equalTextValue(decoded, { kind: "Unknown" }) || equalTextValue(decoded, { kind: "Unimplemented" })) || equalTextValue(decoded, { kind: "NonNull" })) {
                            return jsonbUnresolved(conditionFlavor39324);
                        }
                    }
                    if (admission && token.kind === jsonReadQuote) {
                        const ready: BoolValue = jsonbScalarReady(source, token, utf8);
                        if (ready.kind === "Error") {
                            const error: SqlError = ready.value;
                            return { kind: "Error", value: error };
                        }
                        let conditionFlavor40224: number = unresolvedFlavor;
                        if (ready.kind === "Unknown") {
                            if (conditionFlavor40224 < 1) {
                                conditionFlavor40224 = langruntime.checkedI32(1);
                            }
                        }
                        if (ready.kind === "Unimplemented") {
                            conditionFlavor40224 = langruntime.checkedI32(2);
                        }
                        if (equalBoolValue(ready, { kind: "Unknown" }) || equalBoolValue(ready, { kind: "Unimplemented" })) {
                            return jsonbUnresolved(conditionFlavor40224);
                        }
                        const sizeText: TextValue = decoded;
                        if (sizeText.kind === "Value") {
                            const text: string = langruntime.checkedString(sizeText.value);
                            const content = langruntime.textView(text);
                            let low: bigint = 0n;
                            let high: bigint = 0n;
                            let position1: number = 0;
                            while (position1 < content.length) {
                                low = langruntime.checkedI64(langruntime.checkedI64Add(low, 1n));
                                high = langruntime.checkedI64(langruntime.checkedI64Add(high, 1n));
                                if (langruntime.checkedChar(langruntime.indexView(content, langruntime.checkedIndex(position1))).codePointAt(0)! > 127) {
                                    high = langruntime.checkedI64(langruntime.checkedI64Add(high, 3n));
                                }
                                position1 = langruntime.checkedAdd(position1, 1);
                            }
                            const decision: BoolValue = jsonbStringStorageDecision(low, high);
                            if (decision.kind === "Error") {
                                const error: SqlError = decision.value;
                                return { kind: "Error", value: error };
                            }
                            let conditionFlavor42328: number = unresolvedFlavor;
                            if (decision.kind === "Unknown") {
                                if (conditionFlavor42328 < 1) {
                                    conditionFlavor42328 = langruntime.checkedI32(1);
                                }
                            }
                            if (decision.kind === "Unimplemented") {
                                conditionFlavor42328 = langruntime.checkedI32(2);
                            }
                            if (equalBoolValue(decision, { kind: "Unknown" }) || equalBoolValue(decision, { kind: "Unimplemented" })) {
                                return jsonbUnresolved(conditionFlavor42328);
                            }
                        }
                    }
                    const textStart: number = characters.length;
                    if (decoded.kind === "Value") {
                        const text: string = langruntime.checkedString(decoded.value);
                        const content = langruntime.textView(text);
                        let i: number = 0;
                        while (i < content.length) {
                            langruntime.pushCharacter(characters, langruntime.indexView(content, langruntime.checkedIndex(i)));
                            i = langruntime.checkedAdd(i, 1);
                        }
                    }
                    const current: number = nodes.length;
                    langruntime.pushStruct(nodes, { kind: jsonSyntaxRootKind(token.syntax), child: 0, next: 0, keyStart: keyStart, keyEnd: keyEnd, textStart: textStart, textEnd: characters.length }, copyJsonbNode);
                    if (frame.node === 0) {
                        root = langruntime.checkedIndex(current);
                    }
                    else if (tail === 0) {
                        nodes[langruntime.checkedIndexIn(nodes, frame.node)] = jsonbNodeChild(langruntime.indexStruct(nodes, langruntime.checkedIndex(frame.node), copyJsonbNode), current);
                    }
                    else {
                        nodes[langruntime.checkedIndexIn(nodes, tail)] = jsonbNodeLink(langruntime.indexStruct(nodes, langruntime.checkedIndex(tail), copyJsonbNode), current);
                    }
                    tail = langruntime.checkedIndex(current);
                }
                frames[langruntime.checkedIndexIn(frames, langruntime.checkedSubtract(depth, 1))] = copyJsonbFrame({ state: transition.state, node: frame.node, tail: tail, keyStart: keyStart, keyEnd: keyEnd });
                if (transition.action === jsonSyntaxOpenArray || transition.action === jsonSyntaxOpenObject) {
                    let state: number = jsonSyntaxArrayFirst;
                    if (transition.action === jsonSyntaxOpenObject) {
                        state = langruntime.checkedI32(jsonSyntaxObjectFirst);
                    }
                    const child: JsonbFrame = copyJsonbFrame({ state: state, node: tail, tail: 0, keyStart: 0, keyEnd: 0 });
                    if (depth < frames.length) {
                        frames[langruntime.checkedIndexIn(frames, depth)] = copyJsonbFrame(child);
                    }
                    else {
                        langruntime.pushStruct(frames, child, copyJsonbFrame);
                    }
                    depth = langruntime.checkedAdd(depth, 1);
                }
            }
            position = langruntime.checkedIndex(token.end);
        }
    }
    return jsonbUnresolved(unresolvedFlavor);
}
function jsonbQuote(source: JsonbPayload, begin: number, end: number): string {
    begin = langruntime.checkedIndex(begin);
    end = langruntime.checkedIndex(end);
    const output = langruntime.textBuffer("");
    langruntime.bufferAppend(output, langruntime.checkedChar("\""));
    const hex = langruntime.textView("0123456789abcdef");
    let position: number = begin;
    while (position < end) {
        const character: string = langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position));
        const code: number = langruntime.checkedChar(character).codePointAt(0)!;
        if (character === "\"") {
            langruntime.bufferAppend(output, "\\\"");
        }
        else if (character === "\\") {
            langruntime.bufferAppend(output, "\\\\");
        }
        else if (character === "\b") {
            langruntime.bufferAppend(output, "\\b");
        }
        else if (character === "\f") {
            langruntime.bufferAppend(output, "\\f");
        }
        else if (character === "\n") {
            langruntime.bufferAppend(output, "\\n");
        }
        else if (character === "\r") {
            langruntime.bufferAppend(output, "\\r");
        }
        else if (character === "\t") {
            langruntime.bufferAppend(output, "\\t");
        }
        else if (code < 32) {
            langruntime.bufferAppend(output, "\\u00");
            langruntime.bufferAppend(output, langruntime.checkedChar(langruntime.indexView(hex, langruntime.checkedIndex(langruntime.indexFromI32(langruntime.checkedSignedDivide(code, 16), 0)))));
            langruntime.bufferAppend(output, langruntime.checkedChar(langruntime.indexView(hex, langruntime.checkedIndex(langruntime.indexFromI32(langruntime.checkedSignedRemainder(code, 16), 0)))));
        }
        else {
            langruntime.bufferAppend(output, langruntime.checkedChar(character));
        }
        position = langruntime.checkedAdd(position, 1);
    }
    langruntime.bufferAppend(output, langruntime.checkedChar("\""));
    return langruntime.bufferedText(output);
}
interface JsonbOutputFrame {
    node: number;
    child: number;
}
function copyJsonbOutputFrame(value: JsonbOutputFrame): JsonbOutputFrame {
    return { node: langruntime.checkedIndex(value.node), child: langruntime.checkedIndex(value.child) };
}
function jsonbRender(input: JsonbValue, requireOrder: boolean, pretty: boolean): TextValue {
    input = copyJsonbValue(input);
    requireOrder = langruntime.checkedBool(requireOrder);
    pretty = langruntime.checkedBool(pretty);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "NonNull") {
        const maximum: JsonbKnowledge = copyJsonbKnowledge(input.value);
        if (pretty) {
            return textUnresolved(unresolvedFlavor);
        }
        return { kind: "NonNull" };
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: JsonbPayload = copyJsonbPayload(input.value);
        const output = langruntime.textBuffer("");
        let frames: JsonbOutputFrame[] = [];
        let depth: number = 0;
        let current: number = value.root;
        let visiting: boolean = true;
        while (visiting || depth > 0) {
            if (visiting) {
                const node: JsonbNode = langruntime.indexStruct(value.nodes, langruntime.checkedIndex(current), copyJsonbNode);
                if (node.kind === 0) {
                    langruntime.bufferAppend(output, "null");
                }
                else if (node.kind === 1) {
                    langruntime.bufferAppend(output, "false");
                }
                else if (node.kind === 2) {
                    langruntime.bufferAppend(output, "true");
                }
                else if (node.kind === 3) {
                    let position: number = node.textStart;
                    while (position < node.textEnd) {
                        langruntime.bufferAppend(output, langruntime.checkedChar(langruntime.indexCharacters(value.characters, langruntime.checkedIndex(position))));
                        position = langruntime.checkedAdd(position, 1);
                    }
                }
                else if (node.kind === 4) {
                    const quoted: string = jsonbQuote(value, node.textStart, node.textEnd);
                    langruntime.bufferAppend(output, quoted);
                }
                else {
                    if (node.kind === 6 && requireOrder) {
                        let member: number = node.child;
                        let nonempty: number = 0;
                        let unicode: boolean = false;
                        while (member > 0) {
                            const entry: JsonbNode = langruntime.indexStruct(value.nodes, langruntime.checkedIndex(member), copyJsonbNode);
                            if (entry.keyEnd > entry.keyStart) {
                                nonempty = langruntime.checkedAdd(nonempty, 1);
                            }
                            let position: number = entry.keyStart;
                            while (position < entry.keyEnd) {
                                if (langruntime.checkedChar(langruntime.indexCharacters(value.characters, langruntime.checkedIndex(position))).codePointAt(0)! > 127) {
                                    unicode = langruntime.checkedBool(true);
                                }
                                position = langruntime.checkedAdd(position, 1);
                            }
                            member = langruntime.checkedIndex(entry.next);
                        }
                        if (unicode && nonempty > 1) {
                            return textUnresolved(resolutionContext(unresolvedFlavor));
                        }
                    }
                    if (node.kind === 5) {
                        langruntime.bufferAppend(output, langruntime.checkedChar("["));
                    }
                    else {
                        langruntime.bufferAppend(output, langruntime.checkedChar("{"));
                    }
                    const frame: JsonbOutputFrame = copyJsonbOutputFrame({ node: current, child: node.child });
                    if (depth < frames.length) {
                        frames[langruntime.checkedIndexIn(frames, depth)] = copyJsonbOutputFrame(frame);
                    }
                    else {
                        langruntime.pushStruct(frames, frame, copyJsonbOutputFrame);
                    }
                    depth = langruntime.checkedAdd(depth, 1);
                }
                visiting = langruntime.checkedBool(false);
            }
            else {
                const frame: JsonbOutputFrame = copyJsonbOutputFrame(langruntime.indexStruct(frames, langruntime.checkedIndex(langruntime.checkedSubtract(depth, 1)), copyJsonbOutputFrame));
                const node: JsonbNode = langruntime.indexStruct(value.nodes, langruntime.checkedIndex(frame.node), copyJsonbNode);
                if (frame.child === 0) {
                    if (pretty) {
                        langruntime.bufferAppend(output, langruntime.checkedChar("\n"));
                        let level: number = 0;
                        while (langruntime.checkedAdd(level, 1) < depth) {
                            langruntime.bufferAppend(output, "    ");
                            level = langruntime.checkedAdd(level, 1);
                        }
                    }
                    if (node.kind === 5) {
                        langruntime.bufferAppend(output, langruntime.checkedChar("]"));
                    }
                    else {
                        langruntime.bufferAppend(output, langruntime.checkedChar("}"));
                    }
                    depth = langruntime.checkedIndex(langruntime.checkedSubtract(depth, 1));
                }
                else {
                    const child: JsonbNode = langruntime.indexStruct(value.nodes, langruntime.checkedIndex(frame.child), copyJsonbNode);
                    if (!(frame.child === node.child)) {
                        if (pretty) {
                            langruntime.bufferAppend(output, langruntime.checkedChar(","));
                        }
                        else {
                            langruntime.bufferAppend(output, ", ");
                        }
                    }
                    if (pretty) {
                        langruntime.bufferAppend(output, langruntime.checkedChar("\n"));
                        let level: number = 0;
                        while (level < depth) {
                            langruntime.bufferAppend(output, "    ");
                            level = langruntime.checkedAdd(level, 1);
                        }
                    }
                    if (node.kind === 6) {
                        const key: string = jsonbQuote(value, child.keyStart, child.keyEnd);
                        langruntime.bufferAppend(output, key);
                        langruntime.bufferAppend(output, ": ");
                    }
                    frames[langruntime.checkedIndexIn(frames, langruntime.checkedSubtract(depth, 1))] = copyJsonbOutputFrame({ node: frame.node, child: child.next });
                    current = langruntime.checkedIndex(frame.child);
                    visiting = langruntime.checkedBool(true);
                }
            }
        }
        return { kind: "Value", value: langruntime.bufferedText(output) };
    }
    return textUnresolved(unresolvedFlavor);
}
interface JsonbInputVisit {
    node: number;
    parent: number;
}
function copyJsonbInputVisit(value: JsonbInputVisit): JsonbInputVisit {
    return { node: langruntime.checkedIndex(value.node), parent: langruntime.checkedI32(value.parent) };
}
function jsonbInputSpan(source: JsonbPayload, begin: number, end: number): boolean {
    begin = langruntime.checkedIndex(begin);
    end = langruntime.checkedIndex(end);
    if (end < begin || end > source.characters.length) {
        return false;
    }
    let position: number = begin;
    while (position < end) {
        if (langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position)) === "\0") {
            return false;
        }
        position = langruntime.checkedAdd(position, 1);
    }
    return true;
}
function jsonbInputValid(source: JsonbPayload): boolean {
    let seen: number[] = [];
    let index: number = 0;
    while (index < source.nodes.length) {
        langruntime.pushIndex(seen, 0);
        index = langruntime.checkedAdd(index, 1);
    }
    let pending: JsonbInputVisit[] = [];
    langruntime.pushStruct(pending, { node: source.root, parent: langruntime.checkedSignedNegate(1) }, copyJsonbInputVisit);
    let depth: number = 1;
    while (depth > 0) {
        depth = langruntime.checkedIndex(langruntime.checkedSubtract(depth, 1));
        const visit: JsonbInputVisit = copyJsonbInputVisit(langruntime.indexStruct(pending, langruntime.checkedIndex(depth), copyJsonbInputVisit));
        if (visit.node === 0 || visit.node >= source.nodes.length) {
            return false;
        }
        if (!(langruntime.indexNumber(seen, langruntime.checkedIndex(visit.node)) === 0)) {
            return false;
        }
        seen[langruntime.checkedIndexIn(seen, visit.node)] = langruntime.checkedIndex(1);
        const node: JsonbNode = langruntime.indexStruct(source.nodes, langruntime.checkedIndex(visit.node), copyJsonbNode);
        if (node.kind < 0 || node.kind > 6) {
            return false;
        }
        if (jsonbInputSpan(source, node.textStart, node.textEnd) === false) {
            return false;
        }
        if (visit.parent === 6 && jsonbInputSpan(source, node.keyStart, node.keyEnd) === false) {
            return false;
        }
        if (node.kind < 5 && !(node.child === 0)) {
            return false;
        }
        if (node.kind === 3) {
            const number = langruntime.textBuffer("");
            let position: number = node.textStart;
            while (position < node.textEnd) {
                langruntime.bufferAppend(number, langruntime.checkedChar(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position))));
                position = langruntime.checkedAdd(position, 1);
            }
            const syntax: JsonSyntaxLayout = copyJsonSyntaxLayout(jsonSyntaxScan(langruntime.bufferedText(number)));
            if (syntax.valid === false || !(syntax.kind === 3)) {
                return false;
            }
        }
        if (visit.parent >= 0 && node.next > 0) {
            const sibling: JsonbInputVisit = copyJsonbInputVisit({ node: node.next, parent: visit.parent });
            if (depth < pending.length) {
                pending[langruntime.checkedIndexIn(pending, depth)] = copyJsonbInputVisit(sibling);
            }
            else {
                langruntime.pushStruct(pending, sibling, copyJsonbInputVisit);
            }
            depth = langruntime.checkedAdd(depth, 1);
        }
        if (node.kind >= 5 && node.child > 0) {
            const child: JsonbInputVisit = copyJsonbInputVisit({ node: node.child, parent: node.kind });
            if (depth < pending.length) {
                pending[langruntime.checkedIndexIn(pending, depth)] = copyJsonbInputVisit(child);
            }
            else {
                langruntime.pushStruct(pending, child, copyJsonbInputVisit);
            }
            depth = langruntime.checkedAdd(depth, 1);
        }
    }
    return true;
}
export function jsonbFromTextContext(input: TextValue, utf8: boolean): JsonbValue {
    try {
        utf8 = langruntime.checkedBool(utf8);
        return jsonbParseTextContext(input, true, utf8);
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
function jsonbParseText(input: TextValue, admission: boolean): JsonbValue {
    admission = langruntime.checkedBool(admission);
    return jsonbParseTextContext(input, admission, false);
}
interface JsonbStorageSize {
    low: bigint;
    high: bigint;
    reachable: boolean;
}
function copyJsonbStorageSize(value: JsonbStorageSize): JsonbStorageSize {
    return { low: langruntime.checkedI64(value.low), high: langruntime.checkedI64(value.high), reachable: langruntime.checkedBool(value.reachable) };
}
const jsonbStorageLimit = 268435455n;
const jsonbStorageError = 8584704;
function jsonbStorageBounds(low: bigint, high: bigint): JsonbStorageSize {
    low = langruntime.checkedI64(low);
    high = langruntime.checkedI64(high);
    const ceiling: bigint = langruntime.checkedI64Add(jsonbStorageLimit, 4n);
    let a: bigint = low;
    let b: bigint = high;
    if (a > ceiling) {
        a = langruntime.checkedI64(ceiling);
    }
    if (b > ceiling) {
        b = langruntime.checkedI64(ceiling);
    }
    return { low: a, high: b, reachable: true };
}
function jsonbStorageDecisionKind(size: JsonbStorageSize, isObject: boolean): BoolValue {
    size = copyJsonbStorageSize(size);
    isObject = langruntime.checkedBool(isObject);
    const unresolvedFlavor: number = 0;
    if (size.low > jsonbStorageLimit) {
        if (isObject) {
            return { kind: "Error", value: makeSqlErrorMessage(jsonbStorageError, "total size of jsonb object elements exceeds the maximum of 268435455 bytes") };
        }
        return { kind: "Error", value: makeSqlErrorMessage(jsonbStorageError, "total size of jsonb array elements exceeds the maximum of 268435455 bytes") };
    }
    if (size.high > jsonbStorageLimit) {
        return boolUnresolved(resolutionContext(unresolvedFlavor));
    }
    return { kind: "Value", value: true };
}
function jsonbStorageDecision(size: JsonbStorageSize): BoolValue {
    size = copyJsonbStorageSize(size);
    return jsonbStorageDecisionKind(size, false);
}
function jsonbStringStorageDecision(low: bigint, high: bigint): BoolValue {
    low = langruntime.checkedI64(low);
    high = langruntime.checkedI64(high);
    const decision: BoolValue = jsonbStorageDecision(jsonbStorageBounds(low, high));
    if (decision.kind === "Error") {
        return { kind: "Error", value: makeSqlErrorMessage(jsonbStorageError, "string too long to represent as jsonb string") };
    }
    return decision;
}
function jsonbStorageAligned(value: bigint): bigint {
    value = langruntime.checkedI64(value);
    return langruntime.checkedI64Multiply((langruntime.checkedI64Divide((langruntime.checkedI64Add(value, 3n)), 4n)), 4n);
}
function jsonbStorageAppend(current: JsonbStorageSize, child: JsonbStorageSize, align: boolean, ordered: boolean): JsonbStorageSize {
    current = copyJsonbStorageSize(current);
    child = copyJsonbStorageSize(child);
    align = langruntime.checkedBool(align);
    ordered = langruntime.checkedBool(ordered);
    if (align) {
        if (ordered) {
            return jsonbStorageBounds(langruntime.checkedI64Add(jsonbStorageAligned(current.low), child.low), langruntime.checkedI64Add(jsonbStorageAligned(current.high), child.high));
        }
        return jsonbStorageBounds(langruntime.checkedI64Add(current.low, child.low), langruntime.checkedI64Add(langruntime.checkedI64Add(current.high, child.high), 3n));
    }
    return jsonbStorageBounds(langruntime.checkedI64Add(current.low, child.low), langruntime.checkedI64Add(current.high, child.high));
}
function jsonbStoragePadding(current: JsonbStorageSize, ordered: boolean): JsonbStorageSize {
    current = copyJsonbStorageSize(current);
    ordered = langruntime.checkedBool(ordered);
    if (ordered && current.low === current.high) {
        const padding: bigint = langruntime.checkedI64Subtract(jsonbStorageAligned(current.low), current.low);
        return jsonbStorageBounds(padding, padding);
    }
    return jsonbStorageBounds(0n, 3n);
}
interface JsonbStorageCharacters {
    nonAscii: number[];
    utf8Extra: number[];
}
function jsonbStorageUnicodeBefore(source: JsonbStorageCharacters, end: number): number {
    end = langruntime.checkedIndex(end);
    let low: number = 0;
    let high: number = source.nonAscii.length;
    while (low < high) {
        const distance: number = langruntime.checkedI32(langruntime.checkedIndex((langruntime.checkedSubtract(high, low))));
        const middle: number = langruntime.checkedAdd(low, langruntime.indexFromI32(langruntime.checkedSignedDivide(distance, 2), 0));
        if (langruntime.indexNumber(source.nonAscii, langruntime.checkedIndex(middle)) < end) {
            low = langruntime.checkedIndex(langruntime.checkedAdd(middle, 1));
        }
        else {
            high = langruntime.checkedIndex(middle);
        }
    }
    return low;
}
function jsonbStorageSpan(source: JsonbStorageCharacters, begin: number, end: number, utf8: boolean): JsonbStorageSize {
    begin = langruntime.checkedIndex(begin);
    end = langruntime.checkedIndex(end);
    utf8 = langruntime.checkedBool(utf8);
    const length: number = langruntime.checkedI32(langruntime.checkedIndex((langruntime.checkedSubtract(end, begin))));
    const first: number = jsonbStorageUnicodeBefore(source, begin);
    const last: number = jsonbStorageUnicodeBefore(source, end);
    const unicode: number = langruntime.checkedI32(langruntime.checkedIndex((langruntime.checkedSubtract(last, first))));
    const low: bigint = BigInt(langruntime.checkedI32(length));
    if (utf8) {
        const extra: number = langruntime.checkedSubtract(langruntime.indexNumber(source.utf8Extra, langruntime.checkedIndex(last)), langruntime.indexNumber(source.utf8Extra, langruntime.checkedIndex(first)));
        const bytes: bigint = langruntime.checkedI64Add(low, BigInt(langruntime.checkedI32((langruntime.checkedI32(langruntime.checkedIndex(extra))))));
        return jsonbStorageBounds(bytes, bytes);
    }
    return jsonbStorageBounds(low, langruntime.checkedI64Add(low, langruntime.checkedI64Multiply((BigInt(langruntime.checkedI32(unicode))), 3n)));
}
function jsonbStorageGroup(weight: number): number {
    weight = langruntime.checkedI32(weight);
    let group: number = langruntime.checkedSignedDivide(weight, 4);
    if (weight < 0 && !(langruntime.checkedSignedRemainder(weight, 4) === 0)) {
        group = langruntime.checkedI32(langruntime.checkedSignedSubtract(group, 1));
    }
    return group;
}
function jsonbStorageNumeric(source: JsonbPayload, node: JsonbNode): JsonbStorageSize {
    const number = langruntime.textBuffer("");
    let position: number = node.textStart;
    let fractional: boolean = false;
    let scale: number = 0;
    while (position < node.textEnd) {
        const character: string = langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position));
        langruntime.bufferAppend(number, langruntime.checkedChar(character));
        if (fractional) {
            scale = langruntime.checkedI32(langruntime.checkedSignedAdd(scale, 1));
        }
        if (character === ".") {
            fractional = langruntime.checkedBool(true);
        }
        position = langruntime.checkedAdd(position, 1);
    }
    const layout: NumericLayout = copyNumericLayout(numericParts(langruntime.bufferedText(number)));
    let first: number = 0;
    let groups: number = 0;
    if (!(layout.sign === 0)) {
        first = langruntime.checkedI32(jsonbStorageGroup(layout.weight));
        let significant: number = 0;
        position = langruntime.checkedIndex(layout.first);
        while (position < layout.end) {
            if (!(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(langruntime.checkedAdd(node.textStart, position))) === ".")) {
                significant = langruntime.checkedI32(langruntime.checkedSignedAdd(significant, 1));
            }
            position = langruntime.checkedAdd(position, 1);
        }
        const last: number = jsonbStorageGroup(langruntime.checkedSignedAdd(langruntime.checkedSignedSubtract(layout.weight, significant), 1));
        groups = langruntime.checkedI32(langruntime.checkedSignedAdd(langruntime.checkedSignedSubtract(first, last), 1));
    }
    let header: bigint = 8n;
    if (scale <= 63 && first >= langruntime.checkedSignedNegate(64) && first <= 63) {
        header = langruntime.checkedI64(6n);
    }
    const size: bigint = langruntime.checkedI64Add(header, langruntime.checkedI64Multiply((BigInt(langruntime.checkedI32(groups))), 2n));
    return jsonbStorageBounds(size, size);
}
function jsonbStorageCharacterIndex(source: JsonbPayload): JsonbStorageCharacters {
    let nonAscii: number[] = [];
    let utf8Extra: number[] = [];
    let totalExtra: number = 0;
    langruntime.pushIndex(utf8Extra, 0);
    let position: number = 0;
    while (position < source.characters.length) {
        if (langruntime.checkedChar(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position))).codePointAt(0)! > 127) {
            langruntime.pushIndex(nonAscii, position);
            const character: number = langruntime.checkedChar(langruntime.indexCharacters(source.characters, langruntime.checkedIndex(position))).codePointAt(0)!;
            totalExtra = langruntime.checkedAdd(totalExtra, 1);
            if (character >= 2048) {
                totalExtra = langruntime.checkedAdd(totalExtra, 1);
            }
            if (character >= 65536) {
                totalExtra = langruntime.checkedAdd(totalExtra, 1);
            }
            langruntime.pushIndex(utf8Extra, totalExtra);
        }
        position = langruntime.checkedAdd(position, 1);
    }
    return { nonAscii: nonAscii, utf8Extra: utf8Extra };
}
function jsonbStorageExtents(source: JsonbPayload, characters: JsonbStorageCharacters, utf8: boolean): JsonbStorageSize[] {
    utf8 = langruntime.checkedBool(utf8);
    let sizes: JsonbStorageSize[] = [];
    let index: number = 0;
    while (index < source.nodes.length) {
        langruntime.pushStruct(sizes, { low: 0n, high: 0n, reachable: false }, copyJsonbStorageSize);
        index = langruntime.checkedAdd(index, 1);
    }
    sizes[langruntime.checkedIndexIn(sizes, source.root)] = copyJsonbStorageSize(jsonbStorageBounds(0n, 0n));
    index = langruntime.checkedIndex(1);
    while (index < source.nodes.length) {
        if (langruntime.indexStruct(sizes, langruntime.checkedIndex(index), copyJsonbStorageSize).reachable) {
            let child: number = langruntime.indexStruct(source.nodes, langruntime.checkedIndex(index), copyJsonbNode).child;
            while (child > 0) {
                sizes[langruntime.checkedIndexIn(sizes, child)] = copyJsonbStorageSize(jsonbStorageBounds(0n, 0n));
                child = langruntime.checkedIndex(langruntime.indexStruct(source.nodes, langruntime.checkedIndex(child), copyJsonbNode).next);
            }
        }
        index = langruntime.checkedAdd(index, 1);
    }
    let uncertain: boolean = false;
    index = langruntime.checkedIndex(source.nodes.length);
    while (index > 1) {
        index = langruntime.checkedIndex(langruntime.checkedSubtract(index, 1));
        if (langruntime.indexStruct(sizes, langruntime.checkedIndex(index), copyJsonbStorageSize).reachable) {
            const node: JsonbNode = langruntime.indexStruct(source.nodes, langruntime.checkedIndex(index), copyJsonbNode);
            let size: JsonbStorageSize = copyJsonbStorageSize(jsonbStorageBounds(0n, 0n));
            if (node.kind === 3) {
                if (node.textStart === node.textEnd) {
                    size = copyJsonbStorageSize(jsonbStorageBounds(6n, 16n));
                }
                else {
                    size = copyJsonbStorageSize(jsonbStorageNumeric(source, node));
                }
            }
            else if (node.kind === 4) {
                size = copyJsonbStorageSize(jsonbStorageSpan(characters, node.textStart, node.textEnd, utf8));
            }
            else if (node.kind >= 5) {
                let count: bigint = 0n;
                let keys: JsonbStorageSize = copyJsonbStorageSize(jsonbStorageBounds(0n, 0n));
                let nonempty: number = 0;
                let unicode: boolean = false;
                let child: number = node.child;
                while (child > 0) {
                    count = langruntime.checkedI64(langruntime.checkedI64Add(count, 1n));
                    if (node.kind === 6) {
                        const entry: JsonbNode = langruntime.indexStruct(source.nodes, langruntime.checkedIndex(child), copyJsonbNode);
                        const key: JsonbStorageSize = copyJsonbStorageSize(jsonbStorageSpan(characters, entry.keyStart, entry.keyEnd, utf8));
                        if (!(key.high === key.low)) {
                            unicode = langruntime.checkedBool(true);
                        }
                        if (entry.keyEnd > entry.keyStart) {
                            nonempty = langruntime.checkedAdd(nonempty, 1);
                        }
                        keys = copyJsonbStorageSize(jsonbStorageAppend(keys, key, false, true));
                    }
                    child = langruntime.checkedIndex(langruntime.indexStruct(source.nodes, langruntime.checkedIndex(child), copyJsonbNode).next);
                }
                const ordered: boolean = utf8 || unicode === false || nonempty <= 1;
                let entries: bigint = 4n;
                if (node.kind === 6) {
                    entries = langruntime.checkedI64(8n);
                }
                const header: bigint = langruntime.checkedI64Add(4n, langruntime.checkedI64Multiply(count, entries));
                size = copyJsonbStorageSize(jsonbStorageAppend(jsonbStorageBounds(header, header), keys, false, true));
                child = langruntime.checkedIndex(node.child);
                while (child > 0) {
                    const entry: JsonbNode = langruntime.indexStruct(source.nodes, langruntime.checkedIndex(child), copyJsonbNode);
                    const childSize: JsonbStorageSize = copyJsonbStorageSize(langruntime.indexStruct(sizes, langruntime.checkedIndex(child), copyJsonbStorageSize));
                    const align: boolean = entry.kind === 3 || entry.kind >= 5;
                    if (entry.kind >= 5) {
                        const padding: JsonbStorageSize = copyJsonbStorageSize(jsonbStoragePadding(size, ordered));
                        const total: JsonbStorageSize = copyJsonbStorageSize(jsonbStorageBounds(langruntime.checkedI64Add(childSize.low, padding.low), langruntime.checkedI64Add(childSize.high, padding.high)));
                        const decision: BoolValue = jsonbStorageDecision(total);
                        if (decision.kind === "Error") {
                            sizes[langruntime.checkedIndexIn(sizes, source.root)] = copyJsonbStorageSize(jsonbStorageBounds(langruntime.checkedI64Add(jsonbStorageLimit, 1n), langruntime.checkedI64Add(jsonbStorageLimit, 1n)));
                            return sizes;
                        }
                        if (equalBoolValue(decision, { kind: "Unknown" }) || equalBoolValue(decision, { kind: "Unimplemented" })) {
                            uncertain = langruntime.checkedBool(true);
                        }
                    }
                    size = copyJsonbStorageSize(jsonbStorageAppend(size, childSize, align, ordered));
                    child = langruntime.checkedIndex(entry.next);
                }
                const decision: BoolValue = jsonbStorageDecision(size);
                if (decision.kind === "Error") {
                    sizes[langruntime.checkedIndexIn(sizes, source.root)] = copyJsonbStorageSize(jsonbStorageBounds(langruntime.checkedI64Add(jsonbStorageLimit, 1n), langruntime.checkedI64Add(jsonbStorageLimit, 1n)));
                    return sizes;
                }
                if (equalBoolValue(decision, { kind: "Unknown" }) || equalBoolValue(decision, { kind: "Unimplemented" })) {
                    uncertain = langruntime.checkedBool(true);
                }
            }
            sizes[langruntime.checkedIndexIn(sizes, index)] = copyJsonbStorageSize(size);
        }
    }
    let root: JsonbStorageSize = copyJsonbStorageSize(langruntime.indexStruct(sizes, langruntime.checkedIndex(source.root), copyJsonbStorageSize));
    if (langruntime.indexStruct(source.nodes, langruntime.checkedIndex(source.root), copyJsonbNode).kind < 5) {
        root = copyJsonbStorageSize(jsonbStorageAppend(jsonbStorageBounds(8n, 8n), root, false, true));
    }
    if (uncertain && root.high <= jsonbStorageLimit) {
        root = copyJsonbStorageSize(jsonbStorageBounds(root.low, langruntime.checkedI64Add(jsonbStorageLimit, 1n)));
    }
    sizes[langruntime.checkedIndexIn(sizes, source.root)] = copyJsonbStorageSize(root);
    return sizes;
}
function jsonbStorageLayout(source: JsonbPayload): JsonbStorageSize {
    const characters: JsonbStorageCharacters = jsonbStorageCharacterIndex(source);
    const sizes: JsonbStorageSize[] = jsonbStorageExtents(source, characters, false);
    return langruntime.indexStruct(sizes, langruntime.checkedIndex(source.root), copyJsonbStorageSize);
}
export function jsonbStorageAdmission(source: JsonbPayload): BoolValue {
    try {
        source = copyJsonbPayload(source);
        const isObject: boolean = source.root < source.nodes.length && langruntime.indexStruct(source.nodes, langruntime.checkedIndex(source.root), copyJsonbNode).kind === 6;
        return jsonbStorageDecisionKind(jsonbStorageLayout(source), isObject);
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export const jsonpathNodeRoot = 1;
export const jsonpathNodeCurrent = 2;
export const jsonpathNodeLast = 3;
export const jsonpathNodeString = 4;
export const jsonpathNodeNumber = 5;
export const jsonpathNodeKey = 10;
export const jsonpathNodeIndex = 13;
export const jsonpathNodeSubscript = 14;
export const jsonpathNodeDescendant = 15;
export const jsonpathNodeFilter = 16;
export const jsonpathNodePlus = 20;
export const jsonpathNodeMinus = 21;
export const jsonpathNodeAdd = 22;
export const jsonpathNodeStarts = 35;
export const jsonpathNodeRegex = 36;
export const jsonpathNodeMethod = 100;
export interface JsonpathNode {
    readonly kind: number;
    readonly next: number;
    readonly left: number;
    readonly right: number;
    readonly textStart: number;
    readonly textEnd: number;
    readonly first: number;
    readonly last: number;
    readonly flags: number;
}
export function copyJsonpathNode(value: JsonpathNode): JsonpathNode {
    return { kind: langruntime.checkedI32(value.kind), next: langruntime.checkedIndex(value.next), left: langruntime.checkedIndex(value.left), right: langruntime.checkedIndex(value.right), textStart: langruntime.checkedIndex(value.textStart), textEnd: langruntime.checkedIndex(value.textEnd), first: langruntime.checkedI32(value.first), last: langruntime.checkedI32(value.last), flags: langruntime.checkedI32(value.flags) };
}
export interface JsonpathPayload {
    readonly characters: langruntime.Characters;
    readonly nodes: JsonpathNode[];
    readonly root: number;
    readonly lax: boolean;
}
export function copyJsonpathPayload(value: JsonpathPayload): JsonpathPayload {
    return { characters: langruntime.checkedCharacters(value.characters), nodes: langruntime.checkedStructs(value.nodes, copyJsonpathNode), root: langruntime.checkedIndex(value.root), lax: langruntime.checkedBool(value.lax) };
}
export type JsonpathValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Value";
    readonly value: JsonpathPayload;
} | {
    readonly kind: "StoredText";
    readonly value: string;
} | {
    readonly kind: "Error";
    readonly value: SqlError;
};
export function copyJsonpathValue(value: JsonpathValue): JsonpathValue {
    switch (value.kind) {
        case "Unknown": return { kind: "Unknown" };
        case "Unimplemented": return { kind: "Unimplemented" };
        case "Null": return { kind: "Null" };
        case "Value": return { kind: "Value", value: copyJsonpathPayload(value.value) };
        case "StoredText": return { kind: "StoredText", value: langruntime.checkedString(value.value) };
        case "Error": return { kind: "Error", value: value.value };
    }
}
function jsonpathAccessorKind(kind: number): boolean {
    kind = langruntime.checkedI32(kind);
    return (kind >= jsonpathNodeKey && kind <= jsonpathNodeIndex) || kind === jsonpathNodeDescendant || kind === jsonpathNodeFilter || kind >= jsonpathNodeMethod;
}
function jsonpathMethodArity(kind: number): number {
    kind = langruntime.checkedI32(kind);
    if (kind === 102 || kind === 108 || kind === 111 || kind === 114 || kind === 116 || kind === 123 || kind === 129 || kind === 115 || kind === 122 || kind === 104 || kind === 125 || kind === 118 || kind === 121) {
        return 0;
    }
    if (kind === 128) {
        return 1;
    }
    if (kind === 109 || kind === 126 || kind === 130 || kind === 132) {
        return 2;
    }
    if (kind === 124) {
        return 3;
    }
    return langruntime.checkedSignedNegate(1);
}
function jsonpathPayloadNodeValid(value: JsonpathPayload, index: number): boolean {
    index = langruntime.checkedIndex(index);
    const node: JsonpathNode = langruntime.indexStruct(value.nodes, langruntime.checkedIndex(index), copyJsonpathNode);
    if (node.next >= value.nodes.length || node.left >= value.nodes.length || node.right >= value.nodes.length || node.textStart > node.textEnd || node.textEnd > value.characters.length) {
        return false;
    }
    const kind: number = node.kind;
    if (kind < jsonpathNodeRoot || (kind > jsonpathNodeRegex && kind < jsonpathNodeMethod)) {
        return false;
    }
    if (kind === jsonpathNodeNumber) {
        const text = langruntime.textBuffer("");
        let position: number = node.textStart;
        let negative: boolean = false;
        if (position < node.textEnd && langruntime.indexCharacters(value.characters, langruntime.checkedIndex(position)) === "-") {
            negative = langruntime.checkedBool(true);
            langruntime.bufferAppend(text, langruntime.checkedChar("-"));
            position = langruntime.checkedAdd(position, 1);
        }
        const begin: number = position;
        let point: boolean = false;
        let nonzero: boolean = false;
        let fraction: number = 0;
        while (position < node.textEnd) {
            const character: string = langruntime.indexCharacters(value.characters, langruntime.checkedIndex(position));
            if (character === ".") {
                if (point || position === begin || langruntime.checkedAdd(position, 1) === node.textEnd) {
                    return false;
                }
                point = langruntime.checkedBool(true);
            }
            else if (langruntime.checkedChar(character).codePointAt(0)! >= 48 && langruntime.checkedChar(character).codePointAt(0)! <= 57) {
                if (!(character === "0")) {
                    nonzero = langruntime.checkedBool(true);
                }
                if (point) {
                    fraction = langruntime.checkedAdd(fraction, 1);
                }
                if (position === begin && character === "0" && langruntime.checkedAdd(position, 1) < node.textEnd && !(langruntime.indexCharacters(value.characters, langruntime.checkedIndex(langruntime.checkedAdd(position, 1))) === ".")) {
                    return false;
                }
            }
            else {
                return false;
            }
            langruntime.bufferAppend(text, langruntime.checkedChar(character));
            position = langruntime.checkedAdd(position, 1);
        }
        if (begin === node.textEnd || (negative && nonzero === false) || fraction > 16383) {
            return false;
        }
        const parts: NumericLayout = copyNumericLayout(numericParts(langruntime.bufferedText(text)));
        if (parts.valid === false || !(parts.special === 1) || parts.weight > 131072) {
            return false;
        }
    }
    if (kind === jsonpathNodeRegex) {
        return node.left > 0 && node.right === 0 && node.flags >= 0 && node.flags <= 31 && (langruntime.checkedSignedRemainder((langruntime.checkedSignedDivide(node.flags, 8)), 2) === 0 || node.flags >= 16);
    }
    if (kind >= jsonpathNodeMethod) {
        const arity: number = jsonpathMethodArity(kind);
        if (arity < 0) {
            return false;
        }
        if (arity === 0) {
            return node.left === 0 && node.right === 0;
        }
        if (arity < 3 && !(node.right === 0)) {
            return false;
        }
        if (node.left === 0) {
            return node.right === 0;
        }
        const left: JsonpathNode = langruntime.indexStruct(value.nodes, langruntime.checkedIndex(node.left), copyJsonpathNode);
        let argumentKind: number = jsonpathNodeNumber;
        if (arity === 1) {
            argumentKind = langruntime.checkedI32(jsonpathNodeString);
        }
        if (!(left.kind === argumentKind) || !(left.next === 0)) {
            return false;
        }
        if (node.right > 0) {
            const right: JsonpathNode = langruntime.indexStruct(value.nodes, langruntime.checkedIndex(node.right), copyJsonpathNode);
            if (!(right.kind === jsonpathNodeNumber) || !(right.next === 0)) {
                return false;
            }
        }
        return true;
    }
    if (kind >= jsonpathNodeAdd && kind <= jsonpathNodeStarts) {
        return node.left > 0 && node.right > 0;
    }
    if (kind === jsonpathNodeSubscript) {
        return node.left > 0;
    }
    if (kind === jsonpathNodeIndex || (kind >= jsonpathNodeFilter && kind <= jsonpathNodeMinus)) {
        if ((kind === jsonpathNodePlus || kind === jsonpathNodeMinus) && node.left > 0) {
            const child: JsonpathNode = langruntime.indexStruct(value.nodes, langruntime.checkedIndex(node.left), copyJsonpathNode);
            if (child.kind === jsonpathNodeNumber && child.next === 0) {
                return false;
            }
        }
        return node.left > 0 && node.right === 0;
    }
    if (kind === jsonpathNodeDescendant && (node.first < langruntime.checkedSignedNegate(1) || node.last < langruntime.checkedSignedNegate(1))) {
        return false;
    }
    return node.left === 0 && node.right === 0;
}
interface JsonpathBoundaryVisit {
    node: number;
    filters: number;
    subscript: boolean;
    accessor: boolean;
    list: boolean;
}
function copyJsonpathBoundaryVisit(value: JsonpathBoundaryVisit): JsonpathBoundaryVisit {
    return { node: langruntime.checkedIndex(value.node), filters: langruntime.checkedIndex(value.filters), subscript: langruntime.checkedBool(value.subscript), accessor: langruntime.checkedBool(value.accessor), list: langruntime.checkedBool(value.list) };
}
export type ArrayElement = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Error";
    readonly value: SqlError;
} | {
    readonly kind: "Int2";
    readonly value: number;
} | {
    readonly kind: "Int4";
    readonly value: number;
} | {
    readonly kind: "Int8";
    readonly value: bigint;
} | {
    readonly kind: "Timestamp";
    readonly value: bigint;
} | {
    readonly kind: "Timestamptz";
    readonly value: bigint;
} | {
    readonly kind: "Enum";
    readonly value: EnumPayload;
} | {
    readonly kind: "Date";
    readonly value: number;
} | {
    readonly kind: "Text";
    readonly value: string;
} | {
    readonly kind: "Bool";
    readonly value: boolean;
} | {
    readonly kind: "Numeric";
    readonly value: string;
} | {
    readonly kind: "Json";
    readonly value: JsonPayload;
} | {
    readonly kind: "JsonNonNull";
} | {
    readonly kind: "Jsonb";
    readonly value: JsonbPayload;
} | {
    readonly kind: "JsonbNonNull";
    readonly value: JsonbKnowledge;
} | {
    readonly kind: "Network";
    readonly value: NetworkAddress;
} | {
    readonly kind: "Bit";
    readonly value: string;
} | {
    readonly kind: "Bytea";
    readonly value: string;
} | {
    readonly kind: "Macaddr";
    readonly value: MacAddress;
} | {
    readonly kind: "Macaddr8";
    readonly value: MacAddress;
} | {
    readonly kind: "Uuid";
    readonly value: Uuid;
} | {
    readonly kind: "Float4";
    readonly value: number;
} | {
    readonly kind: "Float8";
    readonly value: bigint;
} | {
    readonly kind: "Time";
    readonly value: bigint;
} | {
    readonly kind: "Timetz";
    readonly value: TimetzPayload;
} | {
    readonly kind: "Interval";
    readonly value: IntervalPayload;
} | {
    readonly kind: "Point";
    readonly value: PointPayload;
} | {
    readonly kind: "Line";
    readonly value: LinePayload;
} | {
    readonly kind: "Lseg";
    readonly value: LsegPayload;
} | {
    readonly kind: "Box";
    readonly value: BoxPayload;
} | {
    readonly kind: "Path";
    readonly value: PathPayload;
} | {
    readonly kind: "Polygon";
    readonly value: PolygonPayload;
} | {
    readonly kind: "Circle";
    readonly value: CirclePayload;
} | {
    readonly kind: "Money";
    readonly value: bigint;
} | {
    readonly kind: "InternalChar";
    readonly value: number;
} | {
    readonly kind: "Oid";
    readonly value: bigint;
} | {
    readonly kind: "Xid";
    readonly value: bigint;
} | {
    readonly kind: "Cid";
    readonly value: bigint;
} | {
    readonly kind: "Snapshot";
    readonly value: SnapshotPayload;
} | {
    readonly kind: "Xid8";
    readonly value: bigint;
} | {
    readonly kind: "PgLsn";
    readonly value: bigint;
} | {
    readonly kind: "Tid";
    readonly value: bigint;
} | {
    readonly kind: "Jsonpath";
    readonly value: JsonpathPayload;
} | {
    readonly kind: "JsonpathStoredText";
    readonly value: string;
} | {
    readonly kind: "Array";
    readonly value: ArrayPayload;
} | {
    readonly kind: "Float4UnspecifiedNan";
} | {
    readonly kind: "Float8UnspecifiedNan";
} | {
    readonly kind: "ByteaUnspecified";
    readonly value: number;
} | {
    readonly kind: "BoxNonNull";
} | {
    readonly kind: "Range";
    readonly value: RangePayload;
} | {
    readonly kind: "Multirange";
    readonly value: MultirangePayload;
} | {
    readonly kind: "Composite";
    readonly value: CompositePayload;
} | {
    readonly kind: "Xml";
    readonly value: string;
} | {
    readonly kind: "XmlRenderedText";
    readonly value: string;
} | {
    readonly kind: "XmlNonNull";
    readonly value: XmlKnowledge;
} | {
    readonly kind: "TextNonNull";
} | {
    readonly kind: "Aclitem";
    readonly value: AclitemPayload;
} | {
    readonly kind: "Tsvector";
    readonly value: TsvectorPayload;
} | {
    readonly kind: "Tsquery";
    readonly value: TsqueryPayload;
} | {
    readonly kind: "AclitemCatalog";
    readonly value: AclitemCatalogPayload;
};
export function copyArrayElement(value: ArrayElement): ArrayElement {
    switch (value.kind) {
        case "Unknown": return { kind: "Unknown" };
        case "Unimplemented": return { kind: "Unimplemented" };
        case "Null": return { kind: "Null" };
        case "Error": return { kind: "Error", value: value.value };
        case "Int2": return { kind: "Int2", value: langruntime.checkedI32(value.value) };
        case "Int4": return { kind: "Int4", value: langruntime.checkedI32(value.value) };
        case "Int8": return { kind: "Int8", value: langruntime.checkedI64(value.value) };
        case "Timestamp": return { kind: "Timestamp", value: langruntime.checkedI64(value.value) };
        case "Timestamptz": return { kind: "Timestamptz", value: langruntime.checkedI64(value.value) };
        case "Enum": return { kind: "Enum", value: value.value };
        case "Date": return { kind: "Date", value: langruntime.checkedI32(value.value) };
        case "Text": return { kind: "Text", value: langruntime.checkedString(value.value) };
        case "Bool": return { kind: "Bool", value: langruntime.checkedBool(value.value) };
        case "Numeric": return { kind: "Numeric", value: langruntime.checkedString(value.value) };
        case "Json": return { kind: "Json", value: value.value };
        case "JsonNonNull": return { kind: "JsonNonNull" };
        case "Jsonb": return { kind: "Jsonb", value: copyJsonbPayload(value.value) };
        case "JsonbNonNull": return { kind: "JsonbNonNull", value: copyJsonbKnowledge(value.value) };
        case "Network": return { kind: "Network", value: value.value };
        case "Bit": return { kind: "Bit", value: langruntime.checkedString(value.value) };
        case "Bytea": return { kind: "Bytea", value: langruntime.checkedString(value.value) };
        case "Macaddr": return { kind: "Macaddr", value: value.value };
        case "Macaddr8": return { kind: "Macaddr8", value: value.value };
        case "Uuid": return { kind: "Uuid", value: value.value };
        case "Float4": return { kind: "Float4", value: langruntime.checkedI32(value.value) };
        case "Float8": return { kind: "Float8", value: langruntime.checkedI64(value.value) };
        case "Time": return { kind: "Time", value: langruntime.checkedI64(value.value) };
        case "Timetz": return { kind: "Timetz", value: value.value };
        case "Interval": return { kind: "Interval", value: value.value };
        case "Point": return { kind: "Point", value: value.value };
        case "Line": return { kind: "Line", value: value.value };
        case "Lseg": return { kind: "Lseg", value: value.value };
        case "Box": return { kind: "Box", value: value.value };
        case "Path": return { kind: "Path", value: copyPathPayload(value.value) };
        case "Polygon": return { kind: "Polygon", value: copyPolygonPayload(value.value) };
        case "Circle": return { kind: "Circle", value: value.value };
        case "Money": return { kind: "Money", value: langruntime.checkedI64(value.value) };
        case "InternalChar": return { kind: "InternalChar", value: langruntime.checkedI32(value.value) };
        case "Oid": return { kind: "Oid", value: langruntime.checkedI64(value.value) };
        case "Xid": return { kind: "Xid", value: langruntime.checkedI64(value.value) };
        case "Cid": return { kind: "Cid", value: langruntime.checkedI64(value.value) };
        case "Snapshot": return { kind: "Snapshot", value: copySnapshotPayload(value.value) };
        case "Xid8": return { kind: "Xid8", value: langruntime.checkedI64(value.value) };
        case "PgLsn": return { kind: "PgLsn", value: langruntime.checkedI64(value.value) };
        case "Tid": return { kind: "Tid", value: langruntime.checkedI64(value.value) };
        case "Jsonpath": return { kind: "Jsonpath", value: copyJsonpathPayload(value.value) };
        case "JsonpathStoredText": return { kind: "JsonpathStoredText", value: langruntime.checkedString(value.value) };
        case "Array": return { kind: "Array", value: copyArrayPayload(value.value) };
        case "Float4UnspecifiedNan": return { kind: "Float4UnspecifiedNan" };
        case "Float8UnspecifiedNan": return { kind: "Float8UnspecifiedNan" };
        case "ByteaUnspecified": return { kind: "ByteaUnspecified", value: langruntime.checkedI32(value.value) };
        case "BoxNonNull": return { kind: "BoxNonNull" };
        case "Range": return { kind: "Range", value: copyRangePayload(value.value) };
        case "Multirange": return { kind: "Multirange", value: copyMultirangePayload(value.value) };
        case "Composite": return { kind: "Composite", value: copyCompositePayload(value.value) };
        case "Xml": return { kind: "Xml", value: langruntime.checkedString(value.value) };
        case "XmlRenderedText": return { kind: "XmlRenderedText", value: langruntime.checkedString(value.value) };
        case "XmlNonNull": return { kind: "XmlNonNull", value: value.value };
        case "TextNonNull": return { kind: "TextNonNull" };
        case "Aclitem": return { kind: "Aclitem", value: value.value };
        case "Tsvector": return { kind: "Tsvector", value: copyTsvectorPayload(value.value) };
        case "Tsquery": return { kind: "Tsquery", value: copyTsqueryPayload(value.value) };
        case "AclitemCatalog": return { kind: "AclitemCatalog", value: value.value };
    }
}
export function arrayElementFamily(input: ArrayElement): number {
    input = copyArrayElement(input);
    if (input.kind === "JsonbNonNull") {
        const maximum: JsonbKnowledge = copyJsonbKnowledge(input.value);
        return 12;
    }
    if (input.kind === "JsonNonNull") {
        return 11;
    }
    if (input.kind === "AclitemCatalog") {
        return 46;
    }
    if (input.kind === "Tsquery") {
        return 48;
    }
    if (input.kind === "Tsvector") {
        return 47;
    }
    if (input.kind === "Aclitem") {
        return 46;
    }
    if (input.kind === "TextNonNull") {
        return 8;
    }
    if (input.kind === "XmlNonNull") {
        return 45;
    }
    if (input.kind === "Xml") {
        return 45;
    }
    if (input.kind === "XmlRenderedText") {
        return 45;
    }
    if (input.kind === "Composite") {
        return 44;
    }
    if (input.kind === "Multirange") {
        return 43;
    }
    if (input.kind === "Range") {
        return 42;
    }
    if (input.kind === "Array") {
        return 41;
    }
    if (input.kind === "Int2") {
        return 1;
    }
    if (input.kind === "Int4") {
        return 2;
    }
    if (input.kind === "Int8") {
        return 3;
    }
    if (input.kind === "Timestamp") {
        return 4;
    }
    if (input.kind === "Timestamptz") {
        return 5;
    }
    if (input.kind === "Enum") {
        return 6;
    }
    if (input.kind === "Date") {
        return 7;
    }
    if (input.kind === "Text") {
        return 8;
    }
    if (input.kind === "Bool") {
        return 9;
    }
    if (input.kind === "Numeric") {
        return 10;
    }
    if (input.kind === "Json") {
        return 11;
    }
    if (input.kind === "Jsonb") {
        return 12;
    }
    if (input.kind === "Network") {
        return 13;
    }
    if (input.kind === "Bit") {
        return 14;
    }
    if (input.kind === "Bytea") {
        return 15;
    }
    if (input.kind === "Macaddr") {
        return 16;
    }
    if (input.kind === "Macaddr8") {
        return 17;
    }
    if (input.kind === "Uuid") {
        return 18;
    }
    if (input.kind === "Float4") {
        return 19;
    }
    if (input.kind === "Float8") {
        return 20;
    }
    if (input.kind === "Time") {
        return 21;
    }
    if (input.kind === "Timetz") {
        return 22;
    }
    if (input.kind === "Interval") {
        return 23;
    }
    if (input.kind === "Point") {
        return 24;
    }
    if (input.kind === "Line") {
        return 25;
    }
    if (input.kind === "Lseg") {
        return 26;
    }
    if (input.kind === "Box") {
        return 27;
    }
    if (input.kind === "Path") {
        return 28;
    }
    if (input.kind === "Polygon") {
        return 29;
    }
    if (input.kind === "Circle") {
        return 30;
    }
    if (input.kind === "Money") {
        return 31;
    }
    if (input.kind === "InternalChar") {
        return 32;
    }
    if (input.kind === "Oid") {
        return 33;
    }
    if (input.kind === "Xid") {
        return 34;
    }
    if (input.kind === "Cid") {
        return 35;
    }
    if (input.kind === "Snapshot") {
        return 36;
    }
    if (input.kind === "Xid8") {
        return 37;
    }
    if (input.kind === "PgLsn") {
        return 38;
    }
    if (input.kind === "Tid") {
        return 39;
    }
    if (input.kind === "JsonpathStoredText") {
        return 40;
    }
    if (input.kind === "Jsonpath") {
        return 40;
    }
    if (input.kind === "Float4UnspecifiedNan") {
        return 19;
    }
    if (input.kind === "Float8UnspecifiedNan") {
        return 20;
    }
    if (input.kind === "ByteaUnspecified") {
        return 15;
    }
    if (input.kind === "BoxNonNull") {
        return 27;
    }
    return 0;
}
export function arrayElementFromArray(input: ArrayValue): ArrayElement {
    input = copyArrayValue(input);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: ArrayPayload = copyArrayPayload(input.value);
        return { kind: "Array", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromTimestamp(input: TimestampValue): ArrayElement {
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: bigint = langruntime.checkedI64(input.value);
        return { kind: "Timestamp", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromTimestamptz(input: TimestamptzValue): ArrayElement {
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: bigint = langruntime.checkedI64(input.value);
        return { kind: "Timestamptz", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromEnum(input: EnumValue): ArrayElement {
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: EnumPayload = input.value;
        return { kind: "Enum", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromDate(input: DateValue): ArrayElement {
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: number = langruntime.checkedI32(input.value);
        return { kind: "Date", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromText(input: TextValue): ArrayElement {
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "NonNull") {
        if (unresolvedFlavor < 1) {
            unresolvedFlavor = langruntime.checkedI32(1);
        }
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (equalTextValue(input, { kind: "NonNull" })) {
        return { kind: "TextNonNull" };
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: string = langruntime.checkedString(input.value);
        return { kind: "Text", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromNumeric(input: NumericValue): ArrayElement {
    try {
        input = copyNumericValue(input);
        let unresolvedFlavor: number = 0;
        if (input.kind === "Unknown") {
            unresolvedFlavor = langruntime.checkedI32(1);
        }
        if (input.kind === "Unimplemented") {
            unresolvedFlavor = langruntime.checkedI32(2);
        }
        if (input.kind === "Error") {
            const error: SqlError = input.value;
            return { kind: "Error", value: error };
        }
        if (input.kind === "Null") {
            return { kind: "Null" };
        }
        if (input.kind === "Value") {
            const value: NumericVar = copyNumericVar(input.value);
            return { kind: "Numeric", value: numericText(value) };
        }
        return arrayElementUnresolved(unresolvedFlavor);
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export function arrayElementFromJsonb(input: JsonbValue): ArrayElement {
    input = copyJsonbValue(input);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "NonNull") {
        const maximum: JsonbKnowledge = copyJsonbKnowledge(input.value);
        return { kind: "JsonbNonNull", value: maximum };
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: JsonbPayload = copyJsonbPayload(input.value);
        return { kind: "Jsonb", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromInterval(input: IntervalValue): ArrayElement {
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: IntervalPayload = input.value;
        return { kind: "Interval", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromPath(input: PathValue): ArrayElement {
    input = copyPathValue(input);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: PathPayload = copyPathPayload(input.value);
        return { kind: "Path", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromPolygon(input: PolygonValue): ArrayElement {
    input = copyPolygonValue(input);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: PolygonPayload = copyPolygonPayload(input.value);
        return { kind: "Polygon", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromXid(input: XidValue): ArrayElement {
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: bigint = langruntime.checkedI64(input.value);
        return { kind: "Xid", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromCid(input: CidValue): ArrayElement {
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: bigint = langruntime.checkedI64(input.value);
        return { kind: "Cid", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromSnapshot(input: SnapshotValue): ArrayElement {
    input = copySnapshotValue(input);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: SnapshotPayload = copySnapshotPayload(input.value);
        return { kind: "Snapshot", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromJsonpath(input: JsonpathValue): ArrayElement {
    input = copyJsonpathValue(input);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "StoredText") {
        const value: string = langruntime.checkedString(input.value);
        return { kind: "JsonpathStoredText", value: value };
    }
    if (input.kind === "Value") {
        const value: JsonpathPayload = copyJsonpathPayload(input.value);
        return { kind: "Jsonpath", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromRange(input: RangeValue): ArrayElement {
    input = copyRangeValue(input);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: RangePayload = copyRangePayload(input.value);
        return { kind: "Range", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementToRange(input: ArrayElement): RangeValue {
    try {
        input = copyArrayElement(input);
        let unresolvedFlavor: number = 0;
        if (input.kind === "Unknown") {
            unresolvedFlavor = langruntime.checkedI32(1);
        }
        if (input.kind === "Unimplemented") {
            unresolvedFlavor = langruntime.checkedI32(2);
        }
        if (input.kind === "Error") {
            const error: SqlError = input.value;
            return { kind: "Error", value: error };
        }
        if (input.kind === "Null") {
            return { kind: "Null" };
        }
        if (input.kind === "Range") {
            const value: RangePayload = copyRangePayload(input.value);
            return makeCoercedRangeValue(value);
        }
        return rangeUnresolved(unresolvedFlavor);
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export function arrayElementFromMultirange(input: MultirangeValue): ArrayElement {
    input = copyMultirangeValue(input);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: MultirangePayload = copyMultirangePayload(input.value);
        return { kind: "Multirange", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromXml(input: XmlValue): ArrayElement {
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "NonNull") {
        if (unresolvedFlavor < 1) {
            unresolvedFlavor = langruntime.checkedI32(1);
        }
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "NonNull") {
        const knowledge: XmlKnowledge = input.value;
        const checked: XmlValue = makeXmlKnowledge(knowledge.document, knowledge.content);
        if (checked.kind === "NonNull") {
            const actual: XmlKnowledge = checked.value;
            return { kind: "XmlNonNull", value: actual };
        }
        return arrayElementUnresolved(unresolvedFlavor);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: string = langruntime.checkedString(input.value);
        return { kind: "Xml", value: value };
    }
    if (input.kind === "RenderedText") {
        const value: string = langruntime.checkedString(input.value);
        return { kind: "XmlRenderedText", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromAclitem(input: AclitemValue): ArrayElement {
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Catalog") {
        const value: AclitemCatalogPayload = input.value;
        return { kind: "AclitemCatalog", value: value };
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (equalAclitemValue(input, { kind: "Null" })) {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: AclitemPayload = input.value;
        return { kind: "Aclitem", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromTsvector(input: TsvectorValue): ArrayElement {
    input = copyTsvectorValue(input);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: TsvectorPayload = copyTsvectorPayload(input.value);
        return { kind: "Tsvector", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementFromTsquery(input: TsqueryValue): ArrayElement {
    input = copyTsqueryValue(input);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: TsqueryPayload = copyTsqueryPayload(input.value);
        return { kind: "Tsquery", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export interface CompositePayload {
    readonly typeName: string;
    readonly fields: ArrayElement[];
}
export function copyCompositePayload(value: CompositePayload): CompositePayload {
    return { typeName: langruntime.checkedString(value.typeName), fields: langruntime.checkedStructs(value.fields, copyArrayElement) };
}
export type CompositeValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Error";
    readonly value: SqlError;
} | {
    readonly kind: "Value";
    readonly value: CompositePayload;
};
export function copyCompositeValue(value: CompositeValue): CompositeValue {
    switch (value.kind) {
        case "Unknown": return { kind: "Unknown" };
        case "Unimplemented": return { kind: "Unimplemented" };
        case "Null": return { kind: "Null" };
        case "Error": return { kind: "Error", value: value.value };
        case "Value": return { kind: "Value", value: copyCompositePayload(value.value) };
    }
}
export function compositeUnknown(): CompositeValue {
    return { kind: "Unknown" };
}
export function compositeNull(): CompositeValue {
    return { kind: "Null" };
}
export function makeCompositeValue(input: CompositePayload): CompositeValue {
    try {
        input = copyCompositePayload(input);
        const unresolvedFlavor: number = 0;
        const identity = langruntime.textView(input.typeName);
        if (identity.length === 0 || input.fields.length > 2147483647) {
            return compositeUnresolved(unresolvedFlavor);
        }
        let index: number = 0;
        while (index < identity.length) {
            if (langruntime.indexView(identity, langruntime.checkedIndex(index)) === "\0") {
                return compositeUnresolved(unresolvedFlavor);
            }
            index = langruntime.checkedAdd(index, 1);
        }
        let fields: ArrayElement[] = input.fields;
        index = langruntime.checkedIndex(0);
        while (index < fields.length) {
            const source: ArrayElement = copyArrayElement(langruntime.indexStruct(fields, langruntime.checkedIndex(index), copyArrayElement));
            const checked: ArrayElement = arrayCoercedOwnedElement(copyArrayElement(source));
            if (checked.kind === "Error") {
                const error: SqlError = checked.value;
                return { kind: "Error", value: error };
            }
            let checkedUnresolved: boolean = false;
            if (checked.kind === "Unknown") {
                checkedUnresolved = langruntime.checkedBool(true);
            }
            if (checked.kind === "Unimplemented") {
                checkedUnresolved = langruntime.checkedBool(true);
            }
            if (checkedUnresolved) {
                const family: number = arrayElementFamily(source);
                if (family >= 41 && family <= 44) {
                    return compositeUnresolved(unresolvedFlavor);
                }
            }
            fields[langruntime.checkedIndexIn(fields, index)] = copyArrayElement(checked);
            index = langruntime.checkedAdd(index, 1);
        }
        return { kind: "Value", value: { typeName: input.typeName, fields: fields } };
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export function makeCompositeFields(typeName: string): CompositeValue {
    try {
        typeName = langruntime.checkedString(typeName);
        const fields: ArrayElement[] = [];
        return makeCompositeValue({ typeName: typeName, fields: fields });
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export function appendCompositeField(input: CompositeValue, field: ArrayElement): CompositeValue {
    try {
        input = copyCompositeValue(input);
        field = copyArrayElement(field);
        if (input.kind === "Value") {
            const value: CompositePayload = copyCompositePayload(input.value);
            let fields: ArrayElement[] = value.fields;
            langruntime.pushStruct(fields, field, copyArrayElement);
            return makeCompositeValue({ typeName: value.typeName, fields: fields });
        }
        return input;
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export function arrayElementFromComposite(input: CompositeValue): ArrayElement {
    input = copyCompositeValue(input);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Value") {
        const value: CompositePayload = copyCompositePayload(input.value);
        return { kind: "Composite", value: value };
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function arrayElementToComposite(input: ArrayElement): CompositeValue {
    input = copyArrayElement(input);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    if (input.kind === "Null") {
        return { kind: "Null" };
    }
    if (input.kind === "Composite") {
        const value: CompositePayload = copyCompositePayload(input.value);
        return { kind: "Value", value: value };
    }
    return compositeUnresolved(unresolvedFlavor);
}
export interface CompositeTypeNode {
    typeName: string;
    kind: number;
    elementType: string;
    child: number;
    fields: number[];
    boundProfile: RangeBoundContext;
}
export function copyCompositeTypeNode(value: CompositeTypeNode): CompositeTypeNode {
    return { typeName: langruntime.checkedString(value.typeName), kind: langruntime.checkedI32(value.kind), elementType: langruntime.checkedString(value.elementType), child: langruntime.checkedIndex(value.child), fields: langruntime.checkedIndices(value.fields), boundProfile: copyRangeBoundContext(value.boundProfile) };
}
export interface CompositeTypeContext {
    nodes: CompositeTypeNode[];
}
export function copyCompositeTypeContext(value: CompositeTypeContext): CompositeTypeContext {
    return { nodes: langruntime.checkedStructs(value.nodes, copyCompositeTypeNode) };
}
export type CompositeTypePlan = {
    kind: "Value";
    value: CompositeTypeContext;
};
export function copyCompositeTypePlan(value: CompositeTypePlan): CompositeTypePlan {
    switch (value.kind) {
        case "Value": return { kind: "Value", value: copyCompositeTypeContext(value.value) };
    }
}
function compositeTypeContextValid(context: CompositeTypeContext): boolean {
    let index: number = 0;
    while (index < context.nodes.length) {
        const node: CompositeTypeNode = copyCompositeTypeNode(langruntime.indexStruct(context.nodes, langruntime.checkedIndex(index), copyCompositeTypeNode));
        if (node.typeName === "" || node.kind < 0 || node.kind > 48) {
            return false;
        }
        if (node.kind === 41 && (node.elementType === "" || node.child >= context.nodes.length)) {
            return false;
        }
        if (node.kind > 0 && node.kind < 41 || node.kind === 42 || node.kind === 43 || node.kind >= 45) {
            const profile: RangeBoundContext = node.boundProfile;
            if (profile.nodes.length === 0 || rangeBoundProfileValid(profile) === false) {
                return false;
            }
            if (!(langruntime.indexStruct(profile.nodes, langruntime.checkedIndex(0), copyRangeBoundProfile).kind === node.kind)) {
                return false;
            }
        }
        let field: number = 0;
        while (field < node.fields.length) {
            if (!(node.kind === 44) || langruntime.indexNumber(node.fields, langruntime.checkedIndex(field)) >= context.nodes.length) {
                return false;
            }
            field = langruntime.checkedAdd(field, 1);
        }
        index = langruntime.checkedAdd(index, 1);
    }
    return context.nodes.length > 0;
}
function compositePrepareCell(input: ArrayElement, context: CompositeTypeContext, index: number): ArrayElement {
    input = copyArrayElement(input);
    index = langruntime.checkedIndex(index);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Null") {
        return input;
    }
    if (input.kind === "Unknown") {
        return input;
    }
    if (input.kind === "Unimplemented") {
        return input;
    }
    if (input.kind === "Error") {
        return input;
    }
    if (index >= context.nodes.length) {
        return arrayElementUnresolved(unresolvedFlavor);
    }
    const node: CompositeTypeNode = copyCompositeTypeNode(langruntime.indexStruct(context.nodes, langruntime.checkedIndex(index), copyCompositeTypeNode));
    if (!(arrayElementFamily(copyArrayElement(input)) === node.kind)) {
        return arrayElementUnresolved(unresolvedFlavor);
    }
    if (input.kind === "Composite") {
        const payload: CompositePayload = copyCompositePayload(input.value);
        if (!(node.kind === 44) || !(payload.typeName === node.typeName) || !(payload.fields.length === node.fields.length)) {
            return arrayElementUnresolved(unresolvedFlavor);
        }
        let fields: ArrayElement[] = [];
        let position: number = 0;
        while (position < payload.fields.length) {
            const original: ArrayElement = copyArrayElement(langruntime.indexStruct(payload.fields, langruntime.checkedIndex(position), copyArrayElement));
            const checked: ArrayElement = compositePrepareCell(copyArrayElement(original), context, langruntime.indexNumber(node.fields, langruntime.checkedIndex(position)));
            if (checked.kind === "Error") {
                const error: SqlError = checked.value;
                return { kind: "Error", value: error };
            }
            let conditionFlavor27312: number = unresolvedFlavor;
            if (checked.kind === "Unknown") {
                if (conditionFlavor27312 < 1) {
                    conditionFlavor27312 = langruntime.checkedI32(1);
                }
            }
            if (checked.kind === "Unknown") {
                let partial: boolean = false;
                if (original.kind === "Unknown") {
                    partial = langruntime.checkedBool(true);
                }
                if (original.kind === "Unimplemented") {
                    partial = langruntime.checkedBool(true);
                }
                if (partial === false) {
                    return arrayElementUnresolved(conditionFlavor27312);
                }
            }
            let conditionFlavor27715: number = unresolvedFlavor;
            if (checked.kind === "Unimplemented") {
                conditionFlavor27715 = langruntime.checkedI32(2);
            }
            if (checked.kind === "Unimplemented") {
                let partial: boolean = false;
                if (original.kind === "Unknown") {
                    partial = langruntime.checkedBool(true);
                }
                if (partial === false) {
                    return arrayElementUnresolved(conditionFlavor27715);
                }
            }
            langruntime.pushStruct(fields, checked, copyArrayElement);
            position = langruntime.checkedAdd(position, 1);
        }
        return arrayElementFromComposite(makeCompositeValue({ typeName: payload.typeName, fields: fields }));
    }
    if (input.kind === "Array") {
        const payload: ArrayPayload = copyArrayPayload(input.value);
        if (!(node.kind === 41) || !(payload.elementType === node.elementType) || !(payload.elementKind === langruntime.indexStruct(context.nodes, langruntime.checkedIndex(node.child), copyCompositeTypeNode).kind)) {
            return arrayElementUnresolved(unresolvedFlavor);
        }
        let elements: ArrayElement[] = [];
        let position: number = 0;
        while (position < payload.elements.length) {
            const original: ArrayElement = copyArrayElement(langruntime.indexStruct(payload.elements, langruntime.checkedIndex(position), copyArrayElement));
            const checked: ArrayElement = compositePrepareCell(copyArrayElement(original), context, node.child);
            let conditionFlavor29412: number = unresolvedFlavor;
            if (checked.kind === "Unknown") {
                if (conditionFlavor29412 < 1) {
                    conditionFlavor29412 = langruntime.checkedI32(1);
                }
            }
            if (checked.kind === "Unknown") {
                let partial: boolean = false;
                if (original.kind === "Unknown") {
                    partial = langruntime.checkedBool(true);
                }
                if (original.kind === "Unimplemented") {
                    partial = langruntime.checkedBool(true);
                }
                if (partial === false) {
                    return arrayElementUnresolved(conditionFlavor29412);
                }
            }
            let conditionFlavor29815: number = unresolvedFlavor;
            if (checked.kind === "Unimplemented") {
                conditionFlavor29815 = langruntime.checkedI32(2);
            }
            if (checked.kind === "Unimplemented") {
                let partial: boolean = false;
                if (original.kind === "Unknown") {
                    partial = langruntime.checkedBool(true);
                }
                if (partial === false) {
                    return arrayElementUnresolved(conditionFlavor29815);
                }
            }
            langruntime.pushStruct(elements, checked, copyArrayElement);
            position = langruntime.checkedAdd(position, 1);
        }
        return arrayElementFromArray(makeArrayValue({ nullBitmap: payload.nullBitmap, elementType: payload.elementType, elementKind: payload.elementKind, dimensions: payload.dimensions, elements: elements }));
    }
    const profile: RangeBoundContext = node.boundProfile;
    return rangePrepareProfiledBound(input, profile);
}
export function compositePrepareScalarCell(checked: ArrayElement): ArrayElement {
    try {
        let unresolvedFlavor: number = 0;
        if (checked.kind === "Unknown") {
            unresolvedFlavor = langruntime.checkedI32(1);
        }
        if (checked.kind === "Unimplemented") {
            unresolvedFlavor = langruntime.checkedI32(2);
        }
        if (checked.kind === "Tsquery") {
            const payload: TsqueryPayload = copyTsqueryPayload(checked.value);
            return arrayElementFromTsquery(makeTsqueryValue(payload));
        }
        if (checked.kind === "Tsvector") {
            const payload: TsvectorPayload = copyTsvectorPayload(checked.value);
            return arrayElementFromTsvector(makeTsvectorValue(payload));
        }
        if (checked.kind === "Enum") {
            const payload: EnumPayload = checked.value;
            return arrayElementFromEnum(makeEnumValue(payload.ordinal));
        }
        if (checked.kind === "Date") {
            const value: number = langruntime.checkedI32(checked.value);
            return arrayElementFromDate(makeStoredDateValue(value));
        }
        if (checked.kind === "Timestamp") {
            const value: bigint = langruntime.checkedI64(checked.value);
            return arrayElementFromTimestamp(makeStoredTimestampValue(value));
        }
        if (checked.kind === "Timestamptz") {
            const value: bigint = langruntime.checkedI64(checked.value);
            return arrayElementFromTimestamptz(makeStoredTimestamptzValue(value));
        }
        if (checked.kind === "Xid") {
            const value: bigint = langruntime.checkedI64(checked.value);
            return arrayElementFromXid(makeXidValue(value));
        }
        if (checked.kind === "Cid") {
            const value: bigint = langruntime.checkedI64(checked.value);
            return arrayElementFromCid(makeCidValue(value));
        }
        if (checked.kind === "Interval") {
            const payload: IntervalPayload = checked.value;
            return arrayElementFromInterval(makeIntervalValue(payload.months, payload.days, payload.time));
        }
        if (checked.kind === "Text") {
            const text: string = langruntime.checkedString(checked.value);
            const characters = langruntime.textView(text);
            let position: number = 0;
            while (position < characters.length) {
                if (langruntime.indexView(characters, langruntime.checkedIndex(position)) === "\0") {
                    return arrayElementUnresolved(unresolvedFlavor);
                }
                position = langruntime.checkedAdd(position, 1);
            }
            return { kind: "Text", value: text };
        }
        if (checked.kind === "ByteaUnspecified") {
            const length: number = langruntime.checkedI32(checked.value);
            if (length < 0) {
                return arrayElementUnresolved(unresolvedFlavor);
            }
        }
        if (checked.kind === "Numeric") {
            const text: string = langruntime.checkedString(checked.value);
            return arrayElementFromNumeric(makeNumericValue(text));
        }
        if (checked.kind === "Json") {
            const payload: JsonPayload = checked.value;
            const value: JsonValue = makeJsonValue(payload.source);
            if (value.kind === "Value") {
                const actual: JsonPayload = value.value;
                if (actual.kind === payload.kind && actual.depth === payload.depth) {
                    return { kind: "Json", value: actual };
                }
            }
            return arrayElementUnresolved(unresolvedFlavor);
        }
        if (checked.kind === "Jsonb") {
            const payload: JsonbPayload = copyJsonbPayload(checked.value);
            return arrayElementFromJsonb(jsonbFromCoercedValue({ kind: "Value", value: payload }));
        }
        if (checked.kind === "XmlNonNull") {
            const value: XmlKnowledge = checked.value;
            return arrayElementFromXml(makeXmlKnowledge(value.document, value.content));
        }
        if (checked.kind === "Xml") {
            const value: string = langruntime.checkedString(checked.value);
            return arrayElementFromXml(makeXmlValue(value));
        }
        if (checked.kind === "XmlRenderedText") {
            const value: string = langruntime.checkedString(checked.value);
            return arrayElementFromXml(xmlFromRenderedText({ kind: "Value", value: value }));
        }
        if (checked.kind === "Jsonpath") {
            const payload: JsonpathPayload = copyJsonpathPayload(checked.value);
            return arrayElementFromJsonpath(jsonpathFromCoercedValue({ kind: "Value", value: payload }));
        }
        if (checked.kind === "JsonpathStoredText") {
            const text: string = langruntime.checkedString(checked.value);
            return arrayElementFromJsonpath(jsonpathFromCoercedValue({ kind: "StoredText", value: text }));
        }
        if (checked.kind === "Snapshot") {
            const payload: SnapshotPayload = copySnapshotPayload(checked.value);
            return arrayElementFromSnapshot(makeSnapshotValue(payload));
        }
        if (checked.kind === "Path") {
            const payload: PathPayload = copyPathPayload(checked.value);
            return arrayElementFromPath(makePathValue(payload));
        }
        if (checked.kind === "Polygon") {
            const payload: PolygonPayload = copyPolygonPayload(checked.value);
            return arrayElementFromPolygon(makePolygonValue(payload));
        }
        return checked;
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export function compositeFromCoercedPlan(input: CompositeValue, plan: CompositeTypePlan): CompositeValue {
    try {
        input = copyCompositeValue(input);
        plan = copyCompositeTypePlan(plan);
        let unresolvedFlavor: number = 0;
        if (input.kind === "Unknown") {
            unresolvedFlavor = langruntime.checkedI32(1);
        }
        if (input.kind === "Unimplemented") {
            unresolvedFlavor = langruntime.checkedI32(2);
        }
        if (input.kind === "Value") {
            const payload: CompositePayload = copyCompositePayload(input.value);
            if (plan.kind === "Value") {
                const context: CompositeTypeContext = copyCompositeTypeContext(plan.value);
                if (compositeTypeContextValid(context) === false) {
                    return compositeUnresolved(unresolvedFlavor);
                }
                if (!(langruntime.indexStruct(context.nodes, langruntime.checkedIndex(0), copyCompositeTypeNode).kind === 44)) {
                    return compositeUnresolved(unresolvedFlavor);
                }
                return arrayElementToComposite(compositePrepareCell({ kind: "Composite", value: payload }, context, 0));
            }
            return compositeUnresolved(unresolvedFlavor);
        }
        return input;
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export interface RangeSupport {
    readonly comparison: number;
    readonly canonical: number;
}
export const rangeComparisonOidVector = 441;
export function makeRangeSupport(comparison: number, canonical: number): RangeSupport {
    comparison = langruntime.checkedI32(comparison);
    canonical = langruntime.checkedI32(canonical);
    return { comparison: comparison, canonical: canonical };
}
export function rangeUnknownSupport(): RangeSupport {
    return { comparison: 0, canonical: 0 };
}
export function rangeBuiltinSupport(typeName: string, elementType: string, kind: number): RangeSupport {
    typeName = langruntime.checkedString(typeName);
    elementType = langruntime.checkedString(elementType);
    kind = langruntime.checkedI32(kind);
    if (typeName === "pg_catalog.int4range" && elementType === "pg_catalog.int4" && kind === 2) {
        return { comparison: 2, canonical: 2 };
    }
    if (typeName === "pg_catalog.int8range" && elementType === "pg_catalog.int8" && kind === 3) {
        return { comparison: 3, canonical: 3 };
    }
    if (typeName === "pg_catalog.daterange" && elementType === "pg_catalog.date" && kind === 7) {
        return { comparison: 7, canonical: 7 };
    }
    if (typeName === "pg_catalog.numrange" && elementType === "pg_catalog.\"numeric\"" && kind === 10) {
        return { comparison: 10, canonical: 1 };
    }
    if (typeName === "pg_catalog.tsrange" && elementType === "pg_catalog.\"timestamp\"" && kind === 4) {
        return { comparison: 4, canonical: 1 };
    }
    if (typeName === "pg_catalog.tstzrange" && elementType === "pg_catalog.timestamptz" && kind === 5) {
        return { comparison: 5, canonical: 1 };
    }
    return rangeUnknownSupport();
}
export function rangeSupportEqual(left: RangeSupport, right: RangeSupport): boolean {
    return left.comparison === right.comparison && left.canonical === right.canonical;
}
export function rangeSupportValid(input: RangeSupport, kind: number): boolean {
    kind = langruntime.checkedI32(kind);
    const comparison: boolean = input.comparison === 0 || (kind === 41 && input.comparison === rangeComparisonOidVector) || (kind === 12 && input.comparison === 120) || (kind === 48 && input.comparison === 148) || (kind === 13 && rangeSupportIsCidr(input)) || (kind === 33 && rangeOidAliasMode(input, "") > 0) || (kind === 8 && (input.comparison === 108 || input.comparison === 200 || input.comparison === 208)) || (input.comparison === kind && (kind === 2 || kind === 3 || kind === 4 || kind === 5 || kind === 6 || kind === 7 || kind === 8 || kind === 10 || kind === 1 || kind === 9 || kind === 12 || kind === 13 || kind === 14 || kind === 15 || kind === 16 || kind === 17 || kind === 18 || kind === 19 || kind === 20 || kind === 21 || kind === 22 || kind === 23 || kind === 31 || kind === 32 || kind === 33 || kind === 37 || kind === 38 || kind === 39 || kind === 41 || kind === 42 || kind === 43 || kind === 44 || kind === 47 || kind === 48));
    const canonical: boolean = input.canonical === 0 || input.canonical === 1 || (input.canonical === kind && (kind === 2 || kind === 3 || kind === 7));
    return comparison && canonical;
}
export function rangeSupportIsCidr(input: RangeSupport): boolean {
    return input.comparison === 100 || input.comparison === 113;
}
export function rangeOidAliasMode(input: RangeSupport, elementType: string): number {
    elementType = langruntime.checkedString(elementType);
    if (input.comparison >= 331 && input.comparison <= 336) {
        return langruntime.checkedSignedSubtract(input.comparison, 330);
    }
    if (input.comparison >= 301 && input.comparison <= 306) {
        return langruntime.checkedSignedSubtract(input.comparison, 300);
    }
    if (elementType === "pg_catalog.regoper") {
        return 2;
    }
    if (elementType === "pg_catalog.regoperator") {
        return 4;
    }
    if (elementType === "pg_catalog.regprocedure") {
        return 3;
    }
    if (elementType === "pg_catalog.regtype") {
        return 5;
    }
    if (elementType === "pg_catalog.regclass" || elementType === "pg_catalog.regcollation" || elementType === "pg_catalog.regconfig" || elementType === "pg_catalog.regdictionary" || elementType === "pg_catalog.regproc") {
        return 1;
    }
    if (elementType === "pg_catalog.regnamespace" || elementType === "pg_catalog.regrole") {
        return 6;
    }
    return 0;
}
export interface RangeBoundField {
    readonly typeName: string;
    readonly child: number;
    readonly comparisonAvailable: boolean;
}
export function copyRangeBoundField(value: RangeBoundField): RangeBoundField {
    return { typeName: langruntime.checkedString(value.typeName), child: langruntime.checkedIndex(value.child), comparisonAvailable: langruntime.checkedBool(value.comparisonAvailable) };
}
export interface RangeBoundProfile {
    readonly typeName: string;
    readonly kind: number;
    readonly comparison: number;
    readonly canonical: number;
    readonly missingComparison: boolean;
    readonly elementType: string;
    readonly child: number;
    readonly enumLabels: string;
    readonly enumCount: number;
    readonly fields: RangeBoundField[];
}
export function copyRangeBoundProfile(value: RangeBoundProfile): RangeBoundProfile {
    return { typeName: langruntime.checkedString(value.typeName), kind: langruntime.checkedI32(value.kind), comparison: langruntime.checkedI32(value.comparison), canonical: langruntime.checkedI32(value.canonical), missingComparison: langruntime.checkedBool(value.missingComparison), elementType: langruntime.checkedString(value.elementType), child: langruntime.checkedIndex(value.child), enumLabels: langruntime.checkedString(value.enumLabels), enumCount: langruntime.checkedI32(value.enumCount), fields: langruntime.checkedStructs(value.fields, copyRangeBoundField) };
}
export interface RangeBoundContext {
    readonly nodes: RangeBoundProfile[];
}
export function copyRangeBoundContext(value: RangeBoundContext): RangeBoundContext {
    return { nodes: langruntime.checkedStructs(value.nodes, copyRangeBoundProfile) };
}
export function emptyRangeBoundContext(): RangeBoundContext {
    const nodes: RangeBoundProfile[] = [];
    return { nodes: nodes };
}
export interface RangePayload {
    readonly typeName: string;
    readonly elementType: string;
    readonly elementKind: number;
    readonly enumLabels: string;
    readonly enumCount: number;
    readonly boundProfile: RangeBoundContext;
    readonly support: RangeSupport;
    readonly empty: boolean;
    readonly lowerInclusive: boolean;
    readonly upperInclusive: boolean;
    readonly bounds: ArrayElement[];
}
export function copyRangePayload(value: RangePayload): RangePayload {
    return { typeName: langruntime.checkedString(value.typeName), elementType: langruntime.checkedString(value.elementType), elementKind: langruntime.checkedI32(value.elementKind), enumLabels: langruntime.checkedString(value.enumLabels), enumCount: langruntime.checkedI32(value.enumCount), boundProfile: copyRangeBoundContext(value.boundProfile), support: value.support, empty: langruntime.checkedBool(value.empty), lowerInclusive: langruntime.checkedBool(value.lowerInclusive), upperInclusive: langruntime.checkedBool(value.upperInclusive), bounds: langruntime.checkedStructs(value.bounds, copyArrayElement) };
}
export type RangeValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Error";
    readonly value: SqlError;
} | {
    readonly kind: "Value";
    readonly value: RangePayload;
};
export function copyRangeValue(value: RangeValue): RangeValue {
    switch (value.kind) {
        case "Unknown": return { kind: "Unknown" };
        case "Unimplemented": return { kind: "Unimplemented" };
        case "Null": return { kind: "Null" };
        case "Error": return { kind: "Error", value: value.value };
        case "Value": return { kind: "Value", value: copyRangePayload(value.value) };
    }
}
function rangePayloadWithSupport(input: RangePayload, support: RangeSupport): RangePayload {
    input = copyRangePayload(input);
    return { typeName: input.typeName, elementType: input.elementType, elementKind: input.elementKind, enumLabels: input.enumLabels, enumCount: input.enumCount, boundProfile: input.boundProfile, support: support, empty: input.empty, lowerInclusive: input.lowerInclusive, upperInclusive: input.upperInclusive, bounds: input.bounds };
}
function rangePayloadWithDefinition(input: RangePayload, labels: string, count: number): RangePayload {
    input = copyRangePayload(input);
    labels = langruntime.checkedString(labels);
    count = langruntime.checkedI32(count);
    return { typeName: input.typeName, elementType: input.elementType, elementKind: input.elementKind, enumLabels: labels, enumCount: count, boundProfile: input.boundProfile, support: input.support, empty: input.empty, lowerInclusive: input.lowerInclusive, upperInclusive: input.upperInclusive, bounds: input.bounds };
}
export function rangeEnumDefinitionValid(labels: string, count: number): boolean {
    labels = langruntime.checkedString(labels);
    count = langruntime.checkedI32(count);
    if (count < 0) {
        return count === langruntime.checkedSignedNegate(1) && labels === "";
    }
    if (count === 0) {
        return labels === "";
    }
    const characters = langruntime.textView(labels);
    let seen: number = 0;
    let start: number = 0;
    let position: number = 0;
    while (position <= characters.length) {
        if (position === characters.length || langruntime.indexView(characters, langruntime.checkedIndex(position)) === "\0") {
            let earlier: number = 0;
            while (earlier < start) {
                let end: number = earlier;
                while (end < characters.length && !(langruntime.indexView(characters, langruntime.checkedIndex(end)) === "\0")) {
                    end = langruntime.checkedAdd(end, 1);
                }
                if (langruntime.checkedSubtract(end, earlier) === langruntime.checkedSubtract(position, start)) {
                    let offset: number = 0;
                    let equal: boolean = true;
                    while (offset < langruntime.checkedSubtract(position, start)) {
                        if (!(langruntime.indexView(characters, langruntime.checkedIndex(langruntime.checkedAdd(earlier, offset))) === langruntime.indexView(characters, langruntime.checkedIndex(langruntime.checkedAdd(start, offset))))) {
                            equal = langruntime.checkedBool(false);
                        }
                        offset = langruntime.checkedAdd(offset, 1);
                    }
                    if (equal) {
                        return false;
                    }
                }
                earlier = langruntime.checkedIndex(langruntime.checkedAdd(end, 1));
            }
            if (seen >= count) {
                return false;
            }
            seen = langruntime.checkedI32(langruntime.checkedSignedAdd(seen, 1));
            start = langruntime.checkedIndex(langruntime.checkedAdd(position, 1));
        }
        position = langruntime.checkedAdd(position, 1);
    }
    return seen === count;
}
export function rangeEnumBoundValid(input: ArrayElement, count: number): boolean {
    input = copyArrayElement(input);
    count = langruntime.checkedI32(count);
    if (input.kind === "Enum") {
        const payload: EnumPayload = input.value;
        return count >= 0 && payload.ordinal >= 0 && payload.ordinal < count && payload.labelOid >= 0n && payload.labelOid <= 4294967295n;
    }
    return true;
}
export function rangeBoundProfileValid(profile: RangeBoundContext): boolean {
    profile = copyRangeBoundContext(profile);
    let index: number = 0;
    while (index < profile.nodes.length) {
        const node: RangeBoundProfile = copyRangeBoundProfile(langruntime.indexStruct(profile.nodes, langruntime.checkedIndex(index), copyRangeBoundProfile));
        if (node.typeName === "" || node.kind < 0 || node.kind > 48) {
            return false;
        }
        if (node.kind >= 41 && node.kind <= 43) {
            if (node.elementType === "" || node.child <= index || node.child >= profile.nodes.length || (!(node.comparison === 0) && !(node.comparison === node.kind) && (!(node.kind === 41) || !(node.comparison === rangeComparisonOidVector)))) {
                return false;
            }
            if (node.comparison === rangeComparisonOidVector && (!(node.typeName === "pg_catalog.oidvector") || !(node.elementType === "pg_catalog.oid") || !(langruntime.indexStruct(profile.nodes, langruntime.checkedIndex(node.child), copyRangeBoundProfile).kind === 33))) {
                return false;
            }
            if (node.kind === 43 && (!(langruntime.indexStruct(profile.nodes, langruntime.checkedIndex(node.child), copyRangeBoundProfile).kind === 42) || !(node.elementType === langruntime.indexStruct(profile.nodes, langruntime.checkedIndex(node.child), copyRangeBoundProfile).typeName))) {
                return false;
            }
            if (node.kind === 42) {
                const child: RangeBoundProfile = copyRangeBoundProfile(langruntime.indexStruct(profile.nodes, langruntime.checkedIndex(node.child), copyRangeBoundProfile));
                if (rangeSupportValid(makeRangeSupport(child.comparison, node.canonical), child.kind) === false) {
                    return false;
                }
            }
        }
        else {
            if (!(node.child === 0) || !(node.elementType === "")) {
                return false;
            }
            if (node.missingComparison) {
                if (!(node.comparison === 0)) {
                    return false;
                }
            }
            else if (rangeSupportValid(makeRangeSupport(node.comparison, 1), node.kind) === false) {
                return false;
            }
        }
        if (node.fields.length > 2147483647 || (!(node.kind === 44) && !(node.fields.length === 0))) {
            return false;
        }
        let field: number = 0;
        while (field < node.fields.length) {
            const entry: RangeBoundField = langruntime.indexStruct(node.fields, langruntime.checkedIndex(field), copyRangeBoundField);
            if (entry.typeName === "" || entry.child <= index || entry.child >= profile.nodes.length) {
                return false;
            }
            field = langruntime.checkedAdd(field, 1);
        }
        if (node.missingComparison && !(node.comparison === 0)) {
            return false;
        }
        if (!(node.kind === 42) && !(node.canonical === 1)) {
            return false;
        }
        if (node.kind === 6) {
            if (rangeEnumDefinitionValid(node.enumLabels, node.enumCount) === false) {
                return false;
            }
        }
        else if (!(node.enumLabels === "") || !(node.enumCount === langruntime.checkedSignedNegate(1))) {
            return false;
        }
        index = langruntime.checkedAdd(index, 1);
    }
    return true;
}
function rangePayloadWithBoundProfile(input: RangePayload, profile: RangeBoundContext): RangePayload {
    input = copyRangePayload(input);
    profile = copyRangeBoundContext(profile);
    return { typeName: input.typeName, elementType: input.elementType, elementKind: input.elementKind, enumLabels: input.enumLabels, enumCount: input.enumCount, boundProfile: profile, support: input.support, empty: input.empty, lowerInclusive: input.lowerInclusive, upperInclusive: input.upperInclusive, bounds: input.bounds };
}
export function rangeBoundContextBranch(profile: RangeBoundContext, start: number): RangeBoundContext {
    profile = copyRangeBoundContext(profile);
    start = langruntime.checkedIndex(start);
    if (start >= profile.nodes.length || rangeBoundProfileValid(profile) === false) {
        return emptyRangeBoundContext();
    }
    if (langruntime.indexStruct(profile.nodes, langruntime.checkedIndex(start), copyRangeBoundProfile).kind < 41 || langruntime.indexStruct(profile.nodes, langruntime.checkedIndex(start), copyRangeBoundProfile).kind >= 45) {
        return emptyRangeBoundContext();
    }
    let indices: number[] = [];
    let index: number = 0;
    while (index < profile.nodes.length) {
        langruntime.pushIndex(indices, profile.nodes.length);
        index = langruntime.checkedAdd(index, 1);
    }
    indices[langruntime.checkedIndexIn(indices, start)] = langruntime.checkedIndex(0);
    index = langruntime.checkedIndex(start);
    let count: number = 0;
    while (index < profile.nodes.length) {
        if (langruntime.indexNumber(indices, langruntime.checkedIndex(index)) < profile.nodes.length) {
            indices[langruntime.checkedIndexIn(indices, index)] = langruntime.checkedIndex(count);
            count = langruntime.checkedAdd(count, 1);
            const node: RangeBoundProfile = copyRangeBoundProfile(langruntime.indexStruct(profile.nodes, langruntime.checkedIndex(index), copyRangeBoundProfile));
            if (node.kind >= 41 && node.kind <= 43) {
                indices[langruntime.checkedIndexIn(indices, node.child)] = langruntime.checkedIndex(0);
            }
            let field: number = 0;
            while (field < node.fields.length) {
                indices[langruntime.checkedIndexIn(indices, langruntime.indexStruct(node.fields, langruntime.checkedIndex(field), copyRangeBoundField).child)] = langruntime.checkedIndex(0);
                field = langruntime.checkedAdd(field, 1);
            }
        }
        index = langruntime.checkedAdd(index, 1);
    }
    let nodes: RangeBoundProfile[] = [];
    index = langruntime.checkedIndex(start);
    while (index < profile.nodes.length) {
        if (langruntime.indexNumber(indices, langruntime.checkedIndex(index)) < profile.nodes.length) {
            const node: RangeBoundProfile = copyRangeBoundProfile(langruntime.indexStruct(profile.nodes, langruntime.checkedIndex(index), copyRangeBoundProfile));
            let child: number = 0;
            if (node.kind >= 41 && node.kind <= 43) {
                child = langruntime.checkedIndex(langruntime.indexNumber(indices, langruntime.checkedIndex(node.child)));
            }
            let fields: RangeBoundField[] = [];
            let field: number = 0;
            while (field < node.fields.length) {
                const entry: RangeBoundField = langruntime.indexStruct(node.fields, langruntime.checkedIndex(field), copyRangeBoundField);
                langruntime.pushStruct(fields, { typeName: entry.typeName, child: langruntime.indexNumber(indices, langruntime.checkedIndex(entry.child)), comparisonAvailable: entry.comparisonAvailable }, copyRangeBoundField);
                field = langruntime.checkedAdd(field, 1);
            }
            langruntime.pushStruct(nodes, { typeName: node.typeName, kind: node.kind, comparison: node.comparison, canonical: node.canonical, missingComparison: node.missingComparison, elementType: node.elementType, child: child, enumLabels: node.enumLabels, enumCount: node.enumCount, fields: fields }, copyRangeBoundProfile);
        }
        index = langruntime.checkedAdd(index, 1);
    }
    return { nodes: nodes };
}
function rangeProfiledValueAt(input: ArrayElement, profile: RangeBoundContext, index: number): ArrayElement {
    input = copyArrayElement(input);
    index = langruntime.checkedIndex(index);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Null") {
        return input;
    }
    if (input.kind === "Unknown") {
        return input;
    }
    if (input.kind === "Unimplemented") {
        return input;
    }
    if (input.kind === "Error") {
        return input;
    }
    if (index >= profile.nodes.length) {
        return arrayElementUnresolved(unresolvedFlavor);
    }
    const node: RangeBoundProfile = copyRangeBoundProfile(langruntime.indexStruct(profile.nodes, langruntime.checkedIndex(index), copyRangeBoundProfile));
    if (!(arrayElementFamily(copyArrayElement(input)) === node.kind)) {
        return arrayElementUnresolved(unresolvedFlavor);
    }
    if (input.kind === "Composite") {
        const payload: CompositePayload = copyCompositePayload(input.value);
        if (!(node.kind === 44) || !(payload.typeName === node.typeName) || !(payload.fields.length === node.fields.length)) {
            return arrayElementUnresolved(unresolvedFlavor);
        }
        let fields: ArrayElement[] = [];
        let position: number = 0;
        while (position < payload.fields.length) {
            const original: ArrayElement = copyArrayElement(langruntime.indexStruct(payload.fields, langruntime.checkedIndex(position), copyArrayElement));
            const checked: ArrayElement = rangeProfiledValueAt(copyArrayElement(original), profile, langruntime.indexStruct(node.fields, langruntime.checkedIndex(position), copyRangeBoundField).child);
            if (checked.kind === "Error") {
                const error: SqlError = checked.value;
                return { kind: "Error", value: error };
            }
            let conditionFlavor62612: number = unresolvedFlavor;
            if (checked.kind === "Unknown") {
                if (conditionFlavor62612 < 1) {
                    conditionFlavor62612 = langruntime.checkedI32(1);
                }
            }
            if (checked.kind === "Unknown") {
                let partial: boolean = false;
                if (original.kind === "Unknown") {
                    partial = langruntime.checkedBool(true);
                }
                if (original.kind === "Unimplemented") {
                    partial = langruntime.checkedBool(true);
                }
                if (partial === false) {
                    return arrayElementUnresolved(conditionFlavor62612);
                }
            }
            let conditionFlavor63615: number = unresolvedFlavor;
            if (checked.kind === "Unimplemented") {
                conditionFlavor63615 = langruntime.checkedI32(2);
            }
            if (checked.kind === "Unimplemented") {
                let partial: boolean = false;
                if (original.kind === "Unknown") {
                    partial = langruntime.checkedBool(true);
                }
                if (partial === false) {
                    return arrayElementUnresolved(conditionFlavor63615);
                }
            }
            langruntime.pushStruct(fields, checked, copyArrayElement);
            position = langruntime.checkedAdd(position, 1);
        }
        return arrayElementFromComposite(makeCompositeValue({ typeName: payload.typeName, fields: fields }));
    }
    if (input.kind === "Array") {
        const payload: ArrayPayload = copyArrayPayload(input.value);
        if (!(payload.elementType === node.elementType) || !(payload.elementKind === langruntime.indexStruct(profile.nodes, langruntime.checkedIndex(node.child), copyRangeBoundProfile).kind)) {
            return arrayElementUnresolved(unresolvedFlavor);
        }
        let elements: ArrayElement[] = [];
        let position: number = 0;
        while (position < payload.elements.length) {
            const original: ArrayElement = copyArrayElement(langruntime.indexStruct(payload.elements, langruntime.checkedIndex(position), copyArrayElement));
            const prepared: ArrayElement = rangeProfiledValueAt(copyArrayElement(original), profile, node.child);
            let conditionFlavor66412: number = unresolvedFlavor;
            if (prepared.kind === "Unknown") {
                if (conditionFlavor66412 < 1) {
                    conditionFlavor66412 = langruntime.checkedI32(1);
                }
            }
            if (prepared.kind === "Unknown") {
                let partial: boolean = false;
                if (original.kind === "Unknown") {
                    partial = langruntime.checkedBool(true);
                }
                if (original.kind === "Unimplemented") {
                    partial = langruntime.checkedBool(true);
                }
                if (partial === false) {
                    return arrayElementUnresolved(conditionFlavor66412);
                }
            }
            let conditionFlavor67415: number = unresolvedFlavor;
            if (prepared.kind === "Unimplemented") {
                conditionFlavor67415 = langruntime.checkedI32(2);
            }
            if (prepared.kind === "Unimplemented") {
                let partial: boolean = false;
                if (original.kind === "Unknown") {
                    partial = langruntime.checkedBool(true);
                }
                if (partial === false) {
                    return arrayElementUnresolved(conditionFlavor67415);
                }
            }
            langruntime.pushStruct(elements, prepared, copyArrayElement);
            position = langruntime.checkedAdd(position, 1);
        }
        return arrayElementFromArray(makeArrayValue({ nullBitmap: payload.nullBitmap, elementType: payload.elementType, elementKind: payload.elementKind, dimensions: payload.dimensions, elements: elements }));
    }
    if (input.kind === "Range") {
        const payload: RangePayload = copyRangePayload(input.value);
        const child: RangeBoundProfile = copyRangeBoundProfile(langruntime.indexStruct(profile.nodes, langruntime.checkedIndex(node.child), copyRangeBoundProfile));
        if (!(payload.typeName === node.typeName) || !(payload.elementType === node.elementType) || !(payload.elementKind === child.kind)) {
            return arrayElementUnresolved(unresolvedFlavor);
        }
        const labels = langruntime.textBuffer("");
        let count: number = langruntime.checkedSignedNegate(1);
        if (child.kind === 6) {
            langruntime.bufferReplace(labels, langruntime.checkedString(child.enumLabels));
            count = langruntime.checkedI32(child.enumCount);
        }
        const context: RangeBoundContext = rangeBoundContextBranch(profile, node.child);
        const value: RangeValue = makeCoercedRangeValue({ typeName: payload.typeName, elementType: payload.elementType, elementKind: payload.elementKind, enumLabels: langruntime.bufferedText(labels), enumCount: count, boundProfile: context, support: makeRangeSupport(child.comparison, node.canonical), empty: payload.empty, lowerInclusive: payload.lowerInclusive, upperInclusive: payload.upperInclusive, bounds: payload.bounds });
        return arrayElementFromRange(value);
    }
    if (input.kind === "Multirange") {
        const payload: MultirangePayload = copyMultirangePayload(input.value);
        const member: RangeBoundProfile = copyRangeBoundProfile(langruntime.indexStruct(profile.nodes, langruntime.checkedIndex(node.child), copyRangeBoundProfile));
        const child: RangeBoundProfile = copyRangeBoundProfile(langruntime.indexStruct(profile.nodes, langruntime.checkedIndex(member.child), copyRangeBoundProfile));
        if (!(payload.typeName === node.typeName) || !(payload.rangeType === node.elementType) || !(payload.elementType === member.elementType) || !(payload.elementKind === child.kind)) {
            return arrayElementUnresolved(unresolvedFlavor);
        }
        let ranges: RangeValue[] = [];
        let position: number = 0;
        while (position < payload.ranges.length) {
            const original: ArrayElement = arrayElementFromRange(copyRangeValue(langruntime.indexStruct(payload.ranges, langruntime.checkedIndex(position), copyRangeValue)));
            const prepared: ArrayElement = rangeProfiledValueAt(original, profile, node.child);
            langruntime.pushStruct(ranges, arrayElementToRange(prepared), copyRangeValue);
            position = langruntime.checkedAdd(position, 1);
        }
        return arrayElementFromMultirange(multirangeFromProfiledRanges(payload.typeName, payload.rangeType, payload.elementType, payload.elementKind, ranges, makeRangeSupport(child.comparison, member.canonical)));
    }
    if (rangeBoundValueValid(copyArrayElement(input), node.typeName === "pg_catalog.cidr") && rangeEnumBoundValid(copyArrayElement(input), node.enumCount)) {
        return compositePrepareScalarCell(input);
    }
    return arrayElementUnresolved(unresolvedFlavor);
}
export function rangePrepareProfiledBound(input: ArrayElement, profile: RangeBoundContext): ArrayElement {
    try {
        input = copyArrayElement(input);
        profile = copyRangeBoundContext(profile);
        let unresolvedFlavor: number = 0;
        if (input.kind === "Unknown") {
            unresolvedFlavor = langruntime.checkedI32(1);
        }
        if (input.kind === "Unimplemented") {
            unresolvedFlavor = langruntime.checkedI32(2);
        }
        if (rangeBoundProfileValid(profile) === false) {
            return arrayElementUnresolved(unresolvedFlavor);
        }
        let nested: boolean = false;
        let index: number = 0;
        while (index < profile.nodes.length) {
            if (langruntime.indexStruct(profile.nodes, langruntime.checkedIndex(index), copyRangeBoundProfile).kind >= 42) {
                nested = langruntime.checkedBool(true);
            }
            index = langruntime.checkedAdd(index, 1);
        }
        let prepared: ArrayElement = input;
        if (nested === false) {
            if (prepared.kind === "Array") {
                const payload: ArrayPayload = copyArrayPayload(prepared.value);
                prepared = copyArrayElement(arrayElementFromArray(makeArrayValue(payload)));
            }
        }
        return rangeProfiledValueAt(prepared, profile, 0);
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
function rangeBoundWordValid(value: number): boolean {
    value = langruntime.checkedI32(value);
    return value >= 0 && value <= 65535;
}
function rangeBoundValueValid(input: ArrayElement, cidr: boolean): boolean {
    input = copyArrayElement(input);
    cidr = langruntime.checkedBool(cidr);
    if (input.kind === "Tsquery") {
        const value: TsqueryPayload = copyTsqueryPayload(input.value);
        const checked: TsqueryValue = makeTsqueryValue(value);
        if (checked.kind === "Value") {
            return true;
        }
        return false;
    }
    if (input.kind === "Tsvector") {
        const value: TsvectorPayload = copyTsvectorPayload(input.value);
        const checked: TsvectorValue = makeTsvectorValue(value);
        if (checked.kind === "Value") {
            return true;
        }
        return false;
    }
    if (input.kind === "AclitemCatalog") {
        const value: AclitemCatalogPayload = input.value;
        return !(equalAclitemValue(makeAclitemCatalogValue(value.privileges, value.grantOptions, value.publicGrantee, value.invalidGrantor), { kind: "Unknown" })) && !(equalAclitemValue(makeAclitemCatalogValue(value.privileges, value.grantOptions, value.publicGrantee, value.invalidGrantor), { kind: "Unimplemented" }));
    }
    if (input.kind === "Aclitem") {
        const value: AclitemPayload = input.value;
        return !(equalAclitemValue(makeAclitemValue(value.grantee, value.grantor, value.privileges, value.grantOptions), { kind: "Unknown" })) && !(equalAclitemValue(makeAclitemValue(value.grantee, value.grantor, value.privileges, value.grantOptions), { kind: "Unimplemented" }));
    }
    if (input.kind === "Int2") {
        const value: number = langruntime.checkedI32(input.value);
        return !(equalInt2Value(makeInt2Value(value), { kind: "Unknown" })) && !(equalInt2Value(makeInt2Value(value), { kind: "Unimplemented" }));
    }
    if (input.kind === "Bit") {
        const value: string = langruntime.checkedString(input.value);
        return !(equalBitValue(makeBitValue(value), { kind: "Unknown" })) && !(equalBitValue(makeBitValue(value), { kind: "Unimplemented" }));
    }
    if (input.kind === "Bytea") {
        const value: string = langruntime.checkedString(input.value);
        const parsed: ByteaValue = makeByteaValue(value);
        if (parsed.kind === "Value") {
            const canonical: string = langruntime.checkedString(parsed.value);
            return canonical === value;
        }
        return false;
    }
    if (input.kind === "Time") {
        const value: bigint = langruntime.checkedI64(input.value);
        return !(equalTimeValue(makeTimeValue(value), { kind: "Unknown" })) && !(equalTimeValue(makeTimeValue(value), { kind: "Unimplemented" }));
    }
    if (input.kind === "Timetz") {
        const value: TimetzPayload = input.value;
        return !(equalTimetzValue(makeTimetzValue(value.time, value.zone), { kind: "Unknown" })) && !(equalTimetzValue(makeTimetzValue(value.time, value.zone), { kind: "Unimplemented" }));
    }
    if (input.kind === "InternalChar") {
        const value: number = langruntime.checkedI32(input.value);
        return !(equalInternalCharValue(makeInternalCharValue(value), { kind: "Unknown" })) && !(equalInternalCharValue(makeInternalCharValue(value), { kind: "Unimplemented" }));
    }
    if (input.kind === "Oid") {
        const value: bigint = langruntime.checkedI64(input.value);
        return !(equalOidValue(makeOidValue(value), { kind: "Unknown" })) && !(equalOidValue(makeOidValue(value), { kind: "Unimplemented" }));
    }
    if (input.kind === "Tid") {
        const value: bigint = langruntime.checkedI64(input.value);
        return !(equalTidValue(makeTidValue(value), { kind: "Unknown" })) && !(equalTidValue(makeTidValue(value), { kind: "Unimplemented" }));
    }
    if (input.kind === "Network") {
        const value: NetworkAddress = input.value;
        if (!(value.family === 4) && !(value.family === 6)) {
            return false;
        }
        if (value.prefix < 0 || value.prefix > 128) {
            return false;
        }
        if (value.family === 4) {
            if (value.prefix > 32 || !(value.word2 === 0) || !(value.word3 === 0) || !(value.word4 === 0) || !(value.word5 === 0) || !(value.word6 === 0) || !(value.word7 === 0)) {
                return false;
            }
        }
        return (cidr === false || networkCidrHostBitsZero(value)) && rangeBoundWordValid(value.word0) && rangeBoundWordValid(value.word1) && rangeBoundWordValid(value.word2) && rangeBoundWordValid(value.word3) && rangeBoundWordValid(value.word4) && rangeBoundWordValid(value.word5) && rangeBoundWordValid(value.word6) && rangeBoundWordValid(value.word7);
    }
    if (input.kind === "Macaddr") {
        const value: MacAddress = input.value;
        return value.word3 === 0 && rangeBoundWordValid(value.word0) && rangeBoundWordValid(value.word1) && rangeBoundWordValid(value.word2);
    }
    if (input.kind === "Macaddr8") {
        const value: MacAddress = input.value;
        return rangeBoundWordValid(value.word0) && rangeBoundWordValid(value.word1) && rangeBoundWordValid(value.word2) && rangeBoundWordValid(value.word3);
    }
    if (input.kind === "Uuid") {
        const value: Uuid = input.value;
        return rangeBoundWordValid(value.word0) && rangeBoundWordValid(value.word1) && rangeBoundWordValid(value.word2) && rangeBoundWordValid(value.word3) && rangeBoundWordValid(value.word4) && rangeBoundWordValid(value.word5) && rangeBoundWordValid(value.word6) && rangeBoundWordValid(value.word7);
    }
    return true;
}
export function makeCoercedRangeValue(input: RangePayload): RangeValue {
    try {
        input = copyRangePayload(input);
        const unresolvedFlavor: number = 0;
        let value: RangePayload = input;
        if (!(value.elementKind === 6)) {
            value = copyRangePayload(rangePayloadWithDefinition(value, "", langruntime.checkedSignedNegate(1)));
        }
        if (rangeEnumDefinitionValid(value.enumLabels, value.enumCount) === false) {
            return rangeUnresolved(unresolvedFlavor);
        }
        if (value.elementKind < 41 || value.elementKind >= 45) {
            const emptyProfile: RangeBoundContext = emptyRangeBoundContext();
            value = copyRangePayload(rangePayloadWithBoundProfile(value, emptyProfile));
        }
        const boundProfile: RangeBoundContext = copyRangeBoundContext(value.boundProfile);
        if (rangeBoundProfileValid(boundProfile) === false) {
            return rangeUnresolved(unresolvedFlavor);
        }
        if (value.boundProfile.nodes.length > 0 && !(langruntime.indexStruct(value.boundProfile.nodes, langruntime.checkedIndex(0), copyRangeBoundProfile).kind === value.elementKind)) {
            return rangeUnresolved(unresolvedFlavor);
        }
        let support: RangeSupport = value.support;
        if (value.typeName === "" || value.elementType === "" || value.elementKind < 1) {
            return rangeUnresolved(unresolvedFlavor);
        }
        if (rangeSupportEqual(support, rangeUnknownSupport())) {
            support = rangeBuiltinSupport(value.typeName, value.elementType, value.elementKind);
        }
        if (rangeSupportValid(support, value.elementKind) === false) {
            return rangeUnresolved(unresolvedFlavor);
        }
        const expected: RangeSupport = rangeBuiltinSupport(value.typeName, value.elementType, value.elementKind);
        if (rangeSupportEqual(expected, rangeUnknownSupport()) === false && rangeSupportEqual(support, expected) === false) {
            return rangeUnresolved(unresolvedFlavor);
        }
        if (value.empty) {
            if (!(value.bounds.length === 0) || value.lowerInclusive || value.upperInclusive) {
                return rangeUnresolved(unresolvedFlavor);
            }
            return { kind: "Value", value: rangePayloadWithSupport(value, support) };
        }
        if (!(value.bounds.length === 2)) {
            return rangeUnresolved(unresolvedFlavor);
        }
        let index: number = 0;
        while (index < value.bounds.length) {
            const bound: ArrayElement = copyArrayElement(langruntime.indexStruct(value.bounds, langruntime.checkedIndex(index), copyArrayElement));
            if (bound.kind === "Error") {
                const error: SqlError = bound.value;
                return { kind: "Error", value: error };
            }
            const kind: number = arrayElementFamily(copyArrayElement(bound));
            if (!(kind === 0) && !(kind === value.elementKind)) {
                return rangeUnresolved(unresolvedFlavor);
            }
            if (rangeBoundValueValid(copyArrayElement(bound), rangeSupportIsCidr(support) || value.elementType === "pg_catalog.cidr") === false) {
                return rangeUnresolved(unresolvedFlavor);
            }
            if (rangeEnumBoundValid(copyArrayElement(bound), value.enumCount) === false) {
                return rangeUnresolved(unresolvedFlavor);
            }
            if (bound.kind === "Null") {
                if ((index === 0 && value.lowerInclusive) || (index === 1 && value.upperInclusive)) {
                    return rangeUnresolved(unresolvedFlavor);
                }
            }
            if (value.elementKind >= 41 && value.elementKind <= 44 && !(kind === 0)) {
                const normalized: ArrayElement = rangePrepareProfiledBound(copyArrayElement(bound), boundProfile);
                if (normalized.kind === "Error") {
                    const error: SqlError = normalized.value;
                    return { kind: "Error", value: error };
                }
                let conditionFlavor93412: number = unresolvedFlavor;
                if (normalized.kind === "Unknown") {
                    if (conditionFlavor93412 < 1) {
                        conditionFlavor93412 = langruntime.checkedI32(1);
                    }
                }
                if (normalized.kind === "Unknown") {
                    return rangeUnresolved(conditionFlavor93412);
                }
                let conditionFlavor934103: number = unresolvedFlavor;
                if (normalized.kind === "Unimplemented") {
                    conditionFlavor934103 = langruntime.checkedI32(2);
                }
                if (normalized.kind === "Unimplemented") {
                    return rangeUnresolved(conditionFlavor934103);
                }
                value.bounds[langruntime.checkedIndexIn(value.bounds, index)] = copyArrayElement(normalized);
            }
            if (bound.kind === "Jsonb") {
                const payload: JsonbPayload = copyJsonbPayload(bound.value);
                const normalized: JsonbValue = jsonbFromCoercedValue({ kind: "Value", value: payload });
                let normalizedFlavor: number = unresolvedFlavor;
                if (normalized.kind === "Unknown") {
                    if (normalizedFlavor < 1) {
                        normalizedFlavor = langruntime.checkedI32(1);
                    }
                }
                if (normalized.kind === "Unimplemented") {
                    normalizedFlavor = langruntime.checkedI32(2);
                }
                let known: boolean = false;
                if (normalized.kind === "Value") {
                    const payload1: JsonbPayload = copyJsonbPayload(normalized.value);
                    value.bounds[langruntime.checkedIndexIn(value.bounds, index)] = copyArrayElement({ kind: "Jsonb", value: payload1 });
                    known = langruntime.checkedBool(true);
                }
                if (known === false) {
                    return rangeUnresolved(normalizedFlavor);
                }
            }
            index = langruntime.checkedAdd(index, 1);
        }
        return { kind: "Value", value: rangePayloadWithSupport(value, support) };
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export function rangeRequireType(input: RangeValue, typeName: string, elementType: string, elementKind: number): RangeValue {
    input = copyRangeValue(input);
    typeName = langruntime.checkedString(typeName);
    elementType = langruntime.checkedString(elementType);
    elementKind = langruntime.checkedI32(elementKind);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Value") {
        const value: RangePayload = copyRangePayload(input.value);
        if (!(value.typeName === typeName) || !(value.elementType === elementType) || !(value.elementKind === elementKind)) {
            return rangeUnresolved(unresolvedFlavor);
        }
        const expected: RangeSupport = rangeBuiltinSupport(typeName, elementType, elementKind);
        if (rangeSupportEqual(expected, rangeUnknownSupport()) === false && rangeSupportEqual(value.support, expected) === false) {
            return rangeUnresolved(unresolvedFlavor);
        }
        return { kind: "Value", value: value };
    }
    return input;
}
export function rangeRequireSupport(input: RangeValue, expected: RangeSupport): RangeValue {
    input = copyRangeValue(input);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Value") {
        const value: RangePayload = copyRangePayload(input.value);
        if (rangeSupportEqual(value.support, expected) === false) {
            return rangeUnresolved(unresolvedFlavor);
        }
        return { kind: "Value", value: value };
    }
    return input;
}
export interface MultirangePayload {
    readonly typeName: string;
    readonly rangeType: string;
    readonly elementType: string;
    readonly elementKind: number;
    readonly support: RangeSupport;
    readonly ranges: RangeValue[];
}
export function copyMultirangePayload(value: MultirangePayload): MultirangePayload {
    return { typeName: langruntime.checkedString(value.typeName), rangeType: langruntime.checkedString(value.rangeType), elementType: langruntime.checkedString(value.elementType), elementKind: langruntime.checkedI32(value.elementKind), support: value.support, ranges: langruntime.checkedStructs(value.ranges, copyRangeValue) };
}
export type MultirangeValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Error";
    readonly value: SqlError;
} | {
    readonly kind: "Value";
    readonly value: MultirangePayload;
};
export function copyMultirangeValue(value: MultirangeValue): MultirangeValue {
    switch (value.kind) {
        case "Unknown": return { kind: "Unknown" };
        case "Unimplemented": return { kind: "Unimplemented" };
        case "Null": return { kind: "Null" };
        case "Error": return { kind: "Error", value: value.value };
        case "Value": return { kind: "Value", value: copyMultirangePayload(value.value) };
    }
}
function multirangeComponent(input: MultirangePayload, position: number, support: RangeSupport): RangeValue {
    position = langruntime.checkedIndex(position);
    const unresolvedFlavor: number = 0;
    let span: RangeValue = copyRangeValue(langruntime.indexStruct(input.ranges, langruntime.checkedIndex(position), copyRangeValue));
    if (span.kind === "Value") {
        const payload: RangePayload = copyRangePayload(span.value);
        span = copyRangeValue(makeCoercedRangeValue(payload));
    }
    const typed: RangeValue = rangeRequireType(span, input.rangeType, input.elementType, input.elementKind);
    const supported: RangeValue = rangeRequireSupport(typed, support);
    if (supported.kind === "Error") {
        const error: SqlError = supported.value;
        return { kind: "Error", value: error };
    }
    let memberFlavor: number = unresolvedFlavor;
    if (supported.kind === "Unknown") {
        memberFlavor = langruntime.checkedI32(1);
    }
    if (supported.kind === "Value") {
        const payload: RangePayload = copyRangePayload(supported.value);
        if (payload.empty) {
            return rangeUnresolved(unresolvedFlavor);
        }
        return { kind: "Value", value: payload };
    }
    return rangeUnresolved(memberFlavor);
}
export function makeCoercedMultirangeValue(input: MultirangePayload): MultirangeValue {
    try {
        input = copyMultirangePayload(input);
        const unresolvedFlavor: number = 0;
        const payload: MultirangePayload = input;
        let support: RangeSupport = payload.support;
        if (payload.typeName === "" || payload.rangeType === "" || payload.elementType === "" || payload.elementKind < 1) {
            return multirangeUnresolved(unresolvedFlavor);
        }
        const expected: RangeSupport = rangeBuiltinSupport(payload.rangeType, payload.elementType, payload.elementKind);
        if (rangeSupportEqual(support, rangeUnknownSupport())) {
            support = expected;
        }
        if (rangeSupportValid(support, payload.elementKind) === false) {
            return multirangeUnresolved(unresolvedFlavor);
        }
        if (rangeSupportEqual(expected, rangeUnknownSupport()) === false && rangeSupportEqual(support, expected) === false) {
            return multirangeUnresolved(unresolvedFlavor);
        }
        let ranges: RangeValue[] = [];
        let index: number = 0;
        while (index < payload.ranges.length) {
            const member: RangeValue = multirangeComponent(payload, index, support);
            if (member.kind === "Error") {
                const error: SqlError = member.value;
                return { kind: "Error", value: error };
            }
            let memberFlavor: number = unresolvedFlavor;
            if (member.kind === "Unknown") {
                if (memberFlavor < 1) {
                    memberFlavor = langruntime.checkedI32(1);
                }
            }
            if (member.kind === "Unimplemented") {
                memberFlavor = langruntime.checkedI32(2);
            }
            let known: boolean = false;
            if (member.kind === "Value") {
                const span: RangePayload = copyRangePayload(member.value);
                langruntime.pushStruct(ranges, { kind: "Value", value: span }, copyRangeValue);
                known = langruntime.checkedBool(true);
            }
            if (known === false) {
                return multirangeUnresolved(memberFlavor);
            }
            index = langruntime.checkedAdd(index, 1);
        }
        return { kind: "Value", value: { typeName: payload.typeName, rangeType: payload.rangeType, elementType: payload.elementType, elementKind: payload.elementKind, support: support, ranges: ranges } };
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export function multirangeFromProfiledRanges(typeName: string, rangeType: string, elementType: string, elementKind: number, ranges: RangeValue[], support: RangeSupport): MultirangeValue {
    try {
        typeName = langruntime.checkedString(typeName);
        rangeType = langruntime.checkedString(rangeType);
        elementType = langruntime.checkedString(elementType);
        elementKind = langruntime.checkedI32(elementKind);
        ranges = langruntime.checkedStructs(ranges, copyRangeValue);
        return makeCoercedMultirangeValue({ typeName: typeName, rangeType: rangeType, elementType: elementType, elementKind: elementKind, support: support, ranges: ranges });
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export interface ArrayDimension {
    readonly lower: number;
    readonly length: number;
}
export function copyArrayDimension(value: ArrayDimension): ArrayDimension {
    return { lower: langruntime.checkedI32(value.lower), length: langruntime.checkedI32(value.length) };
}
export interface ArrayPayload {
    readonly nullBitmap: BoolValue;
    readonly elementType: string;
    readonly elementKind: number;
    readonly dimensions: ArrayDimension[];
    readonly elements: ArrayElement[];
}
export function copyArrayPayload(value: ArrayPayload): ArrayPayload {
    return { nullBitmap: value.nullBitmap, elementType: langruntime.checkedString(value.elementType), elementKind: langruntime.checkedI32(value.elementKind), dimensions: langruntime.checkedStructs(value.dimensions, copyArrayDimension), elements: langruntime.checkedStructs(value.elements, copyArrayElement) };
}
export type ArrayValue = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Null";
} | {
    readonly kind: "Error";
    readonly value: SqlError;
} | {
    readonly kind: "Value";
    readonly value: ArrayPayload;
};
export function copyArrayValue(value: ArrayValue): ArrayValue {
    switch (value.kind) {
        case "Unknown": return { kind: "Unknown" };
        case "Unimplemented": return { kind: "Unimplemented" };
        case "Null": return { kind: "Null" };
        case "Error": return { kind: "Error", value: value.value };
        case "Value": return { kind: "Value", value: copyArrayPayload(value.value) };
    }
}
export type ArrayArguments = {
    readonly kind: "Unknown";
} | {
    readonly kind: "Unimplemented";
} | {
    readonly kind: "Error";
    readonly value: SqlError;
} | {
    readonly kind: "Value";
    readonly value: ArrayPayload;
};
export function copyArrayArguments(value: ArrayArguments): ArrayArguments {
    switch (value.kind) {
        case "Unknown": return { kind: "Unknown" };
        case "Unimplemented": return { kind: "Unimplemented" };
        case "Error": return { kind: "Error", value: value.value };
        case "Value": return { kind: "Value", value: copyArrayPayload(value.value) };
    }
}
export function arrayValueValidity(input: BoolValue, unknownValid: boolean): CheckOutcome {
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    let conditionFlavor544: number = unresolvedFlavor;
    if (input.kind === "Unknown") {
        if (conditionFlavor544 < 1) {
            conditionFlavor544 = langruntime.checkedI32(1);
        }
    }
    if (input.kind === "Unimplemented") {
        conditionFlavor544 = langruntime.checkedI32(2);
    }
    if ((equalBoolValue(input, { kind: "Unknown" }) || equalBoolValue(input, { kind: "Unimplemented" })) && unknownValid === false) {
        return checkUnresolved(conditionFlavor544);
    }
    return { kind: "True" };
}
export function arrayValidityFinish(left: CheckOutcome, right: CheckOutcome): CheckOutcome {
    if (equalCheckOutcome(left, { kind: "Unknown" }) && equalCheckOutcome(right, { kind: "Unimplemented" })) {
        return right;
    }
    if (equalCheckOutcome(left, { kind: "Unknown" }) || equalCheckOutcome(left, { kind: "Unimplemented" })) {
        return left;
    }
    if (left.kind === "Error") {
        return left;
    }
    return right;
}
export function arrayValidityResult(validity: CheckOutcome, result: CheckOutcome): CheckOutcome {
    if (equalCheckOutcome(validity, { kind: "Unknown" }) && equalCheckOutcome(result, { kind: "Unimplemented" })) {
        return result;
    }
    if (caseGuardStops(validity)) {
        return validity;
    }
    return result;
}
export function arrayUnknown(): ArrayValue {
    return { kind: "Unknown" };
}
export function arrayNull(): ArrayValue {
    return { kind: "Null" };
}
function arrayCoercedOwnedElement(element: ArrayElement): ArrayElement {
    element = copyArrayElement(element);
    if (element.kind === "Tsquery") {
        const value: TsqueryPayload = copyTsqueryPayload(element.value);
        return arrayElementFromTsquery(makeTsqueryValue(value));
    }
    if (element.kind === "Tsvector") {
        const value: TsvectorPayload = copyTsvectorPayload(element.value);
        return arrayElementFromTsvector(makeTsvectorValue(value));
    }
    if (element.kind === "AclitemCatalog") {
        const value: AclitemCatalogPayload = element.value;
        return arrayElementFromAclitem(makeAclitemCatalogValue(value.privileges, value.grantOptions, value.publicGrantee, value.invalidGrantor));
    }
    if (element.kind === "Aclitem") {
        const value: AclitemPayload = element.value;
        return arrayElementFromAclitem(makeAclitemValue(value.grantee, value.grantor, value.privileges, value.grantOptions));
    }
    if (element.kind === "XmlNonNull") {
        const value: XmlKnowledge = element.value;
        return arrayElementFromXml(makeXmlKnowledge(value.document, value.content));
    }
    if (element.kind === "Xml") {
        const value: string = langruntime.checkedString(element.value);
        return arrayElementFromXml(makeXmlValue(value));
    }
    if (element.kind === "XmlRenderedText") {
        const value: string = langruntime.checkedString(element.value);
        return arrayElementFromXml(xmlFromRenderedText({ kind: "Value", value: value }));
    }
    if (element.kind === "Composite") {
        const payload: CompositePayload = copyCompositePayload(element.value);
        return arrayElementFromComposite(makeCompositeValue(payload));
    }
    if (element.kind === "Array") {
        const nested: ArrayPayload = copyArrayPayload(element.value);
        return arrayElementFromArray(makeArrayValue(nested));
    }
    if (element.kind === "Range") {
        const payload: RangePayload = copyRangePayload(element.value);
        return arrayElementFromRange(makeCoercedRangeValue(payload));
    }
    if (element.kind === "Multirange") {
        const payload: MultirangePayload = copyMultirangePayload(element.value);
        return arrayElementFromMultirange(makeCoercedMultirangeValue(payload));
    }
    return element;
}
export function makeArrayValue(input: ArrayPayload): ArrayValue {
    try {
        input = copyArrayPayload(input);
        const unresolvedFlavor: number = 0;
        let elements: ArrayElement[] = input.elements;
        let position: number = 0;
        while (position < elements.length) {
            const checked: ArrayElement = arrayCoercedOwnedElement(copyArrayElement(langruntime.indexStruct(elements, langruntime.checkedIndex(position), copyArrayElement)));
            if (checked.kind === "Error") {
                const error: SqlError = checked.value;
                return { kind: "Error", value: error };
            }
            let conditionFlavor3748: number = unresolvedFlavor;
            if (checked.kind === "Unknown") {
                if (conditionFlavor3748 < 1) {
                    conditionFlavor3748 = langruntime.checkedI32(1);
                }
            }
            if (checked.kind === "Unknown") {
                const family: number = arrayElementFamily(copyArrayElement(langruntime.indexStruct(elements, langruntime.checkedIndex(position), copyArrayElement)));
                if ((family >= 41 && family <= 44) || family === 46 || family === 47 || family === 48) {
                    return arrayUnresolved(conditionFlavor3748);
                }
            }
            let conditionFlavor37911: number = unresolvedFlavor;
            if (checked.kind === "Unimplemented") {
                conditionFlavor37911 = langruntime.checkedI32(2);
            }
            if (checked.kind === "Unimplemented") {
                const family: number = arrayElementFamily(copyArrayElement(langruntime.indexStruct(elements, langruntime.checkedIndex(position), copyArrayElement)));
                if ((family >= 41 && family <= 44) || family === 46 || family === 47 || family === 48) {
                    return arrayUnresolved(conditionFlavor37911);
                }
            }
            elements[langruntime.checkedIndexIn(elements, position)] = copyArrayElement(checked);
            position = langruntime.checkedAdd(position, 1);
        }
        const identity = langruntime.textView(input.elementType);
        if (identity.length === 0 || input.elementKind < 1 || input.elementKind > 48) {
            return arrayUnresolved(unresolvedFlavor);
        }
        position = langruntime.checkedIndex(0);
        while (position < identity.length) {
            if (langruntime.indexView(identity, langruntime.checkedIndex(position)) === "\0") {
                return arrayUnresolved(unresolvedFlavor);
            }
            position = langruntime.checkedAdd(position, 1);
        }
        if (input.dimensions.length > 6) {
            return arrayUnresolved(unresolvedFlavor);
        }
        let count: bigint = 0n;
        if (input.dimensions.length > 0) {
            count = langruntime.checkedI64(1n);
        }
        position = langruntime.checkedIndex(0);
        while (position < input.dimensions.length) {
            const dimension: ArrayDimension = langruntime.indexStruct(input.dimensions, langruntime.checkedIndex(position), copyArrayDimension);
            if (dimension.length < 0) {
                return arrayUnresolved(unresolvedFlavor);
            }
            const length: bigint = BigInt(langruntime.checkedI32(dimension.length));
            const end: bigint = langruntime.checkedI64Add((BigInt(langruntime.checkedI32(dimension.lower))), length);
            if (end > 2147483648n || (length > 0n && count > langruntime.checkedI64Divide(2147483647n, length))) {
                return arrayUnresolved(unresolvedFlavor);
            }
            if (length === 0n && dimension.lower === langruntime.checkedSignedSubtract(langruntime.checkedSignedNegate(2147483647), 1)) {
                return arrayUnresolved(unresolvedFlavor);
            }
            count = langruntime.checkedI64(langruntime.checkedI64Multiply(count, length));
            position = langruntime.checkedAdd(position, 1);
        }
        if (!(count === BigInt(langruntime.checkedI32((langruntime.checkedI32(langruntime.checkedIndex(elements.length))))))) {
            return arrayUnresolved(unresolvedFlavor);
        }
        position = langruntime.checkedIndex(0);
        while (position < elements.length) {
            const kind: number = arrayElementFamily(copyArrayElement(langruntime.indexStruct(elements, langruntime.checkedIndex(position), copyArrayElement)));
            if (!(kind === 0) && !(kind === input.elementKind)) {
                return arrayUnresolved(unresolvedFlavor);
            }
            position = langruntime.checkedAdd(position, 1);
        }
        let nullBitmap: BoolValue = input.nullBitmap;
        if (equalBoolValue(nullBitmap, { kind: "Null" })) {
            return arrayUnresolved(unresolvedFlavor);
        }
        if (nullBitmap.kind === "Error") {
            return arrayUnresolved(unresolvedFlavor);
        }
        position = langruntime.checkedIndex(0);
        while (position < elements.length) {
            const element: ArrayElement = copyArrayElement(langruntime.indexStruct(elements, langruntime.checkedIndex(position), copyArrayElement));
            if (element.kind === "Null") {
                if (equalBoolValue(nullBitmap, { kind: "Value", value: false })) {
                    return arrayUnresolved(unresolvedFlavor);
                }
                nullBitmap = { kind: "Value", value: true };
            }
            position = langruntime.checkedAdd(position, 1);
        }
        return { kind: "Value", value: { elementType: input.elementType, elementKind: input.elementKind, dimensions: input.dimensions, elements: elements, nullBitmap: nullBitmap } };
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export function makeArrayArguments(elementType: string, elementKind: number): ArrayArguments {
    elementType = langruntime.checkedString(elementType);
    elementKind = langruntime.checkedI32(elementKind);
    const dimensions: ArrayDimension[] = [];
    const elements: ArrayElement[] = [];
    return { kind: "Value", value: { nullBitmap: { kind: "Value", value: false }, elementType: elementType, elementKind: elementKind, dimensions: dimensions, elements: elements } };
}
export function appendArrayDimension(input: ArrayArguments, lower: number, length: number): ArrayArguments {
    try {
        input = copyArrayArguments(input);
        lower = langruntime.checkedI32(lower);
        length = langruntime.checkedI32(length);
        if (input.kind === "Value") {
            const value: ArrayPayload = copyArrayPayload(input.value);
            let dimensions: ArrayDimension[] = value.dimensions;
            langruntime.pushStruct(dimensions, { lower: lower, length: length }, copyArrayDimension);
            return { kind: "Value", value: { nullBitmap: value.nullBitmap, elementType: value.elementType, elementKind: value.elementKind, dimensions: dimensions, elements: value.elements } };
        }
        return input;
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export function appendArrayArgument(input: ArrayArguments, element: ArrayElement): ArrayArguments {
    try {
        input = copyArrayArguments(input);
        element = copyArrayElement(element);
        if (input.kind === "Error") {
            return input;
        }
        if (element.kind === "Error") {
            const error: SqlError = element.value;
            return { kind: "Error", value: error };
        }
        if (input.kind === "Value") {
            const value: ArrayPayload = copyArrayPayload(input.value);
            const nullBitmap: BoolValue = arrayBitmapUnion(value.nullBitmap, arrayElementBitmap(copyArrayElement(element)));
            let elements: ArrayElement[] = value.elements;
            langruntime.pushStruct(elements, element, copyArrayElement);
            return { kind: "Value", value: { nullBitmap: nullBitmap, elementType: value.elementType, elementKind: value.elementKind, dimensions: value.dimensions, elements: elements } };
        }
        return input;
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export function finishArrayArguments(input: ArrayArguments): ArrayValue {
    try {
        input = copyArrayArguments(input);
        let unresolvedFlavor: number = 0;
        if (input.kind === "Unknown") {
            unresolvedFlavor = langruntime.checkedI32(1);
        }
        if (input.kind === "Unimplemented") {
            unresolvedFlavor = langruntime.checkedI32(2);
        }
        if (input.kind === "Error") {
            const error: SqlError = input.value;
            return { kind: "Error", value: error };
        }
        if (input.kind === "Value") {
            const value: ArrayPayload = copyArrayPayload(input.value);
            return makeArrayValue(value);
        }
        return arrayUnresolved(unresolvedFlavor);
    }
    catch (cause) {
        return langruntime.beyondEngineLength(cause, { kind: "Unknown" });
    }
}
export function arrayBitmapUnion(left: BoolValue, right: BoolValue): BoolValue {
    let unresolvedFlavor: number = 0;
    if (left.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (right.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (left.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (right.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (equalBoolValue(left, { kind: "Value", value: true }) || equalBoolValue(right, { kind: "Value", value: true })) {
        return { kind: "Value", value: true };
    }
    if (equalBoolValue(left, { kind: "Value", value: false }) && equalBoolValue(right, { kind: "Value", value: false })) {
        return { kind: "Value", value: false };
    }
    return boolUnresolved(unresolvedFlavor);
}
export function arrayElementBitmap(input: ArrayElement): BoolValue {
    input = copyArrayElement(input);
    let unresolvedFlavor: number = 0;
    if (input.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (input.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    let conditionFlavor204: number = unresolvedFlavor;
    if (input.kind === "Unknown") {
        if (conditionFlavor204 < 1) {
            conditionFlavor204 = langruntime.checkedI32(1);
        }
    }
    if (input.kind === "Unknown") {
        return boolUnresolved(conditionFlavor204);
    }
    let conditionFlavor227: number = unresolvedFlavor;
    if (input.kind === "Unimplemented") {
        conditionFlavor227 = langruntime.checkedI32(2);
    }
    if (input.kind === "Unimplemented") {
        return boolUnresolved(conditionFlavor227);
    }
    if (input.kind === "Null") {
        return { kind: "Value", value: true };
    }
    if (input.kind === "Error") {
        const error: SqlError = input.value;
        return { kind: "Error", value: error };
    }
    return { kind: "Value", value: false };
}
const dateFieldOverflow = 3452552;
export function orFinish(left: CheckOutcome, right: CheckOutcome): CheckOutcome {
    let unresolvedFlavor: number = 0;
    if (left.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (right.kind === "Unknown") {
        unresolvedFlavor = langruntime.checkedI32(1);
    }
    if (left.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (right.kind === "Unimplemented") {
        unresolvedFlavor = langruntime.checkedI32(2);
    }
    if (left.kind === "Error") {
        const error: SqlError = left.value;
        return { kind: "Error", value: error };
    }
    if (right.kind === "Error") {
        const error: SqlError = right.value;
        return { kind: "Error", value: error };
    }
    if (equalCheckOutcome(left, { kind: "True" }) || equalCheckOutcome(right, { kind: "True" })) {
        return { kind: "True" };
    }
    let conditionFlavor604: number = unresolvedFlavor;
    if (left.kind === "Unknown") {
        if (conditionFlavor604 < 1) {
            conditionFlavor604 = langruntime.checkedI32(1);
        }
    }
    if (left.kind === "Unimplemented") {
        conditionFlavor604 = langruntime.checkedI32(2);
    }
    if (right.kind === "Unknown") {
        if (conditionFlavor604 < 1) {
            conditionFlavor604 = langruntime.checkedI32(1);
        }
    }
    if (right.kind === "Unimplemented") {
        conditionFlavor604 = langruntime.checkedI32(2);
    }
    if ((equalCheckOutcome(left, { kind: "Unknown" }) || equalCheckOutcome(left, { kind: "Unimplemented" })) || (equalCheckOutcome(right, { kind: "Unknown" }) || equalCheckOutcome(right, { kind: "Unimplemented" }))) {
        return checkUnresolved(conditionFlavor604);
    }
    if (equalCheckOutcome(left, { kind: "Null" }) || equalCheckOutcome(right, { kind: "Null" })) {
        return { kind: "Null" };
    }
    return { kind: "False" };
}
export function caseGuardStops(value: CheckOutcome): boolean {
    if (equalCheckOutcome(value, { kind: "Unknown" }) || equalCheckOutcome(value, { kind: "Unimplemented" })) {
        return true;
    }
    if (value.kind === "Error") {
        return true;
    }
    return false;
}
export function caseGuardTakes(value: CheckOutcome): boolean {
    return equalCheckOutcome(value, { kind: "True" });
}
