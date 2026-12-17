import { withGeneratedHeader } from '../generated-header.js'
import { checkRustAsset } from '../shared/check-rust-assets.js'

// A PostgreSQL numeric: exact, carrying its scale, NaN and the infinities, with PostgreSQL's own
// arithmetic and comparison from the CHECK evaluator. The value is opaque: it is made from text
// or a bigint, read back as its exact text, and is a numeric by construction. Its tag names the
// numeric module's type, whichever name a module declares the type by.
const numericDeclaration = (numeric: string, result: string, error: string): string =>
  `interface ${numeric} {
  readonly [Symbol.toStringTag]: 'PgsidNumeric'
  toString(): string
  toJSON(): string
  toNumber(): number
  add(other: ${numeric}): ${result}
  sub(other: ${numeric}): ${result}
  mul(other: ${numeric}): ${result}
  div(other: ${numeric}): ${result}
  mod(other: ${numeric}): ${result}
  neg(): ${numeric}
  abs(): ${numeric}
  round(scale?: number): ${result}
  trunc(scale?: number): ${numeric}
  compare(other: ${numeric}): -1 | 0 | 1
  equals(other: ${numeric}): boolean
  isNaN(): boolean
  isInfinite(): boolean
  sign(): number
}
type ${result} = { readonly ok: true; readonly value: ${numeric} } | { readonly ok: false; readonly error: ${error} }
interface ${error} extends globalThis.Error {
  readonly kind: 'sql'
  readonly code: string
}`

// The numeric a generated module declares for itself, by a name no table, enum or domain takes.
export const typescriptNumericDeclaration = numericDeclaration(
  '_PgsidNumeric',
  '_PgsidNumericResult',
  '_PgsidNumericError',
)

// The module emitted as pgsid/numeric.ts, reading the evaluator in pgsid/evaluator: the
// directory's CHECK evaluator where its checks need one, else the evaluator the asset build
// prunes to what this module uses. A value from another copy of this module, as outputs without a
// schema each have their own, is recognised by its registered symbol.
export const typescriptNumericModule = `import * as operations from "./evaluator/pg_catalog/operations.js";
import * as runtime from "./evaluator/checkruntime/runtime.js";
${numericDeclaration('PgsidNumeric', 'PgsidNumericResult', 'PgsidNumericError').replace(/^(interface|type) /gmu, 'export $1 ')}
const numericBrand = Symbol.for("pgsid.numeric");
const numericTexts = new WeakMap<object, string>();
class NumericSqlError extends Error implements PgsidNumericError {
  readonly kind = "sql";
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "SqlError";
    this.code = code;
  }
}
function numericResult(value: runtime.NumericValue): PgsidNumericResult {
  if (value.kind === "Value") return { ok: true, value: numericOf(runtime.numericText(value.value)) };
  if (value.kind === "Error") return { ok: false, error: new NumericSqlError(value.value.state.toString(36).toUpperCase().padStart(5, "0"), runtime.sqlErrorMessage(value.value).message) };
  throw new Error("The numeric operation has no result");
}
// An operation PostgreSQL never refuses; an error from it is the evaluator's fault.
function numericValue(value: runtime.NumericValue): PgsidNumeric {
  const result = numericResult(value);
  if (!result.ok) throw result.error;
  return result.value;
}
function numericOperand(value: unknown): runtime.NumericValue {
  const operand = isNumeric(value) ? runtime.makeNumericValue(value.toString()) : null;
  if (operand?.kind !== "Value") throw new TypeError("A numeric operand must be a numeric value");
  return operand;
}
function numericScale(scale: number): runtime.Int4Value {
  if (!Number.isInteger(scale) || scale < -2147483648 || scale > 2147483647) throw new TypeError("A numeric scale must be a 32-bit integer");
  return runtime.makeInt4Value(scale);
}
class Numeric implements PgsidNumeric {
  constructor(text: string) {
    numericTexts.set(this, text);
  }
  get [Symbol.toStringTag](): "PgsidNumeric" {
    return "PgsidNumeric";
  }
  [Symbol.toPrimitive](hint: string): string {
    // Arithmetic and comparison operators would act on the text; the methods act on the number.
    if (hint !== "string") throw new TypeError("A numeric value is compared and computed with its methods");
    return this.toString();
  }
  toString(): string {
    return numericTexts.get(this)!;
  }
  toJSON(): string {
    return this.toString();
  }
  // The nearest double, so precision beyond it, and the scale, are lost.
  toNumber(): number {
    return Number(this.toString());
  }
  add(other: PgsidNumeric): PgsidNumericResult {
    return numericResult(operations.numericAddO3d7(numericOperand(this), numericOperand(other)));
  }
  sub(other: PgsidNumeric): PgsidNumericResult {
    return numericResult(operations.numericSubYs09(numericOperand(this), numericOperand(other)));
  }
  mul(other: PgsidNumeric): PgsidNumericResult {
    return numericResult(operations.numericMulBj4l(numericOperand(this), numericOperand(other)));
  }
  div(other: PgsidNumeric): PgsidNumericResult {
    return numericResult(operations.numericDivPnzm(numericOperand(this), numericOperand(other)));
  }
  mod(other: PgsidNumeric): PgsidNumericResult {
    return numericResult(operations.numericMod8ywz(numericOperand(this), numericOperand(other)));
  }
  neg(): PgsidNumeric {
    return numericValue(operations.numericUminusWcmy(numericOperand(this)));
  }
  abs(): PgsidNumeric {
    return numericValue(operations.numericAbs6g5e(numericOperand(this)));
  }
  round(scale?: number): PgsidNumericResult {
    return numericResult(scale === undefined ? operations.roundMmpo(numericOperand(this)) : operations.roundOtcq(numericOperand(this), numericScale(scale)));
  }
  trunc(scale?: number): PgsidNumeric {
    return numericValue(scale === undefined ? operations.truncDghz(numericOperand(this)) : operations.truncHay3(numericOperand(this), numericScale(scale)));
  }
  // PostgreSQL's order, in which NaN equals itself and follows every other value.
  compare(other: PgsidNumeric): -1 | 0 | 1 {
    const result = operations.numericCmp6h4s(numericOperand(this), numericOperand(other));
    if (result.kind !== "Value") throw new Error("The numeric comparison has no result");
    return Math.sign(result.value) as -1 | 0 | 1;
  }
  equals(other: PgsidNumeric): boolean {
    const result = operations.numericEqFw7r(numericOperand(this), numericOperand(other));
    if (result.kind !== "Value") throw new Error("The numeric comparison has no result");
    return result.value;
  }
  isNaN(): boolean {
    return this.toString() === "NaN";
  }
  isInfinite(): boolean {
    return this.toString() === "Infinity" || this.toString() === "-Infinity";
  }
  // -1, 0 or 1, or NaN for NaN.
  sign(): number {
    return Number(numericValue(operations.sign2rsu(numericOperand(this))).toString());
  }
}
Object.defineProperty(Numeric.prototype, numericBrand, { value: true });
function numericOf(text: string): PgsidNumeric {
  return Object.freeze(new Numeric(text));
}
export function isNumeric(value: unknown): value is PgsidNumeric {
  return typeof value === "object" && value !== null && (value as Record<symbol, unknown>)[numericBrand] === true;
}
// A numeric from a bigint, or from its text, read as PostgreSQL reads numeric input, which can
// refuse it.
export function numeric(value: bigint): PgsidNumeric;
export function numeric(value: string): PgsidNumericResult;
export function numeric(value: string | bigint): PgsidNumeric | PgsidNumericResult {
  if (typeof value === "bigint") return numericOf(value.toString());
  if (typeof value !== "string") throw new TypeError("A numeric is made from a string or a bigint");
  return numericResult(operations.scalarNumericFromText(runtime.makeTextValue(value)));
}
// A numeric the server sent, whose text is already numeric output.
export function numericFromServer(text: string): PgsidNumeric {
  return numericOf(text);
}
`

export type TypescriptNumericFile = { path: string; content: string }

// The evaluator files the numeric module reaches, translated and pruned when the asset is built.
export function typescriptNumericFiles(): TypescriptNumericFile[] {
  return (
    JSON.parse(checkRustAsset('typescript-numeric.json').toString('utf8')) as {
      files: TypescriptNumericFile[]
    }
  ).files
}

// The numeric module, at a path relative to the directory that holds it, with its evaluator files
// unless the directory's own evaluator serves it.
export function typescriptNumericArtifacts(evaluator = true): TypescriptNumericFile[] {
  return [
    { path: 'numeric.ts', content: typescriptNumericModule },
    ...(evaluator
      ? typescriptNumericFiles().map((file) => ({ ...file, path: `evaluator/${file.path}` }))
      : []),
  ].map((file) => ({ ...file, content: withGeneratedHeader('typescript', file.content) }))
}
