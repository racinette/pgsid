import { describe, expect, it } from 'vitest'
import { printItem } from '../../src/codegen/rust/ast.js'
import {
  Block,
  bool,
  borrow,
  cloned,
  elseWhen,
  entryFunction,
  int,
  int4Minimum,
  invoke,
  isFalse,
  str,
} from '../../src/codegen/shared/check-rust-block.js'
import { rustStringLiteral } from '../../src/codegen/shared/rust-literals.js'

const counter = (): ((prefix: string) => string) => {
  let next = 0
  return (prefix) => `${prefix}_${next++}`
}
const newBlock = (): Block => new Block(counter())
// A block reaches text only as the body of an item.
const printed = (block: Block): string =>
  printItem({ kind: 'fn', name: 'f', parameters: [], body: block.statements() })
const body = (...lines: string[]): string =>
  ['fn f() {', ...lines.map((line) => `    ${line}`), '}'].join('\n')

describe('CHECK evaluator block builder', () => {
  it('prints each statement form', () => {
    const block = newBlock()
    const value = block.bind('value', invoke('make_int4_value', int(1)))
    block.let('copy', cloned(value))
    block.declare('state', 'CheckOutcome', invoke('check_from_bool', value))
    block.assign('state', invoke('and_finish', 'state', borrow(value)))
    block.assign('state', 'copy')
    expect(printed(block)).toBe(
      body(
        'let value_0 = make_int4_value(1);',
        'let copy = value_0.clone();',
        'let mut state: CheckOutcome = check_from_bool(value_0);',
        'state = and_finish(state, &value_0);',
        'state = copy;',
      ),
    )
  })

  it('prints every operand form', () => {
    const block = newBlock()
    block.let(
      'all',
      invoke(
        'f',
        'name',
        borrow('name'),
        cloned('name'),
        int(0),
        int(-1),
        int(42n),
        int('7'),
        int(0, 'i64'),
        int(-2, 'i64'),
        int(-9223372036854775808n, 'i64'),
        int('9223372036854775807', 'i64'),
        int4Minimum(),
        bool(true),
        bool(false),
        str('text'),
      ),
    )
    expect(printed(block)).toBe(
      body(
        'let all = f(name, &name, name.clone(), 0, -1, 42, 7, 0i64, -2i64, -9223372036854775808i64, 9223372036854775807i64, -2147483647 - 1, true, false, "text");',
      ),
    )
  })

  it('writes a string literal exactly as rustStringLiteral does', () => {
    for (const value of [
      '',
      'plain',
      'quote " inside',
      'back\\slash',
      'line\nbreak\r\ttab',
      'nul \0 bell \u0007 escape \u001b delete \u007f',
      'café ü 日本',
      'emoji 😀',
      'C1 \u0085 nbsp  ',
      '\0',
    ]) {
      const block = newBlock()
      block.let('x', str(value))
      expect(printed(block)).toBe(body(`let x = ${rustStringLiteral(value)};`))
    }
  })

  it('rejects integer literals that are not one decimal integer', () => {
    for (const value of ['1.5', '0x1', '01', '-', '', ' 1', '1 ', '1e3', '--1', '+1'])
      expect(() => int(value), value).toThrow('Invalid Rust integer literal')
    expect(() => int(1.5)).toThrow('safe integer')
    expect(() => int(Number.MAX_SAFE_INTEGER + 1)).toThrow('safe integer')
    expect(() => int(Number.NaN)).toThrow('safe integer')
  })

  it('accepts only one identifier where a name is expected', () => {
    const block = newBlock()
    for (const text of ['x.clone()', 'a, b', '', '1a', '&x', 'x y', 'f(x)', '-1', 'a::b'])
      expect(() => block.let('x', text), text).toThrow('Invalid Rust binding')
    expect(() => block.let('x.y', 'x')).toThrow('Invalid Rust binding')
    expect(() => block.assign('x = y', 'x')).toThrow('Invalid Rust binding')
    expect(() => invoke('f(x)')).toThrow('Invalid Rust function name')
    expect(() => invoke('a::b')).toThrow('Invalid Rust function name')
    expect(() => invoke('f', 'a, b')).toThrow('Invalid Rust binding')
    expect(() => borrow('x.clone()')).toThrow('Invalid Rust binding')
    expect(() => cloned('a, b')).toThrow('Invalid Rust binding')
    expect(() => block.declare('x', 'Vec<i32>', 'y')).toThrow('Invalid Rust type')
    expect(() => block.bind('bad prefix', 'y')).toThrow('Invalid Rust binding')
    expect(block.isEmpty()).toBe(true)
  })

  it('accepts no call where an operand is expected', () => {
    // Checked by the compiler alone: each line below must fail to typecheck.
    const rejected = (block: Block): void => {
      // @ts-expect-error a call is not an operand
      invoke('f', invoke('g'))
      // @ts-expect-error a call is not an operand
      borrow(invoke('g'))
      // @ts-expect-error a condition is not an operand
      invoke('f', isFalse(invoke('g')))
      // @ts-expect-error a condition is not a value
      block.let('x', isFalse(invoke('g')))
      // @ts-expect-error an operand is only made by the constructors
      invoke('f', { node: { kind: 'path', path: ['x'] } })
    }
    expect(rejected).toBeTypeOf('function')
  })

  it('nests when, else-if chains and loops', () => {
    const block = newBlock()
    block.when(
      isFalse(invoke('case_guard_stops', 'guard')),
      (running) => {
        running.loop(invoke('continues', borrow('state')), (body) => {
          body.assign('state', invoke('step', 'state'))
          body.when(invoke('done', 'state'), (done) => done.assign('flag', bool(true)))
        })
      },
      elseWhen(
        invoke('case_guard_takes', 'guard'),
        (taken) => taken.assign('result', 'guard'),
        (otherwise) => otherwise.assign('result', invoke('check_unknown')),
      ),
    )
    block.when(invoke('a'), newBlock(), newBlock())
    expect(printed(block)).toBe(
      body(
        'if case_guard_stops(guard) == false {',
        '    while continues(&state) {',
        '        state = step(state);',
        '        if done(state) {',
        '            flag = true;',
        '        };',
        '    }',
        '} else if case_guard_takes(guard) {',
        '    result = guard;',
        '} else {',
        '    result = check_unknown();',
        '};',
        'if a() {} else {};',
      ),
    )
  })

  it('fills branches in order, so fresh names follow the arms', () => {
    const block = newBlock()
    block.when(
      invoke('first'),
      (then) => then.bind('then', invoke('f')),
      elseWhen(
        invoke('second'),
        (then) => then.bind('second', invoke('f')),
        (otherwise) => otherwise.bind('otherwise', invoke('f')),
      ),
    )
    block.bind('after', invoke('f'))
    expect(printed(block)).toContain('let then_0 = f();')
    expect(printed(block)).toContain('let second_1 = f();')
    expect(printed(block)).toContain('let otherwise_2 = f();')
    expect(printed(block)).toContain('let after_3 = f();')
  })

  it('copies a block given as a branch at the time it is placed', () => {
    const block = newBlock()
    const branch = block.child()
    branch.assign('x', 'y')
    block.when(invoke('c'), branch)
    branch.assign('x', 'z')
    expect(printed(block)).toBe(body('if c() {', '    x = y;', '};'))
  })

  it('appends, prepends, marks and rolls back', () => {
    const block = newBlock()
    const other = block.child()
    other.assign('b', 'c')
    block.assign('a', 'b')
    const mark = block.mark()
    block.append(other)
    block.assign('d', 'e')
    expect(printed(block)).toBe(body('a = b;', 'b = c;', 'd = e;'))
    block.rollback(mark)
    expect(printed(block)).toBe(body('a = b;'))
    const first = block.child()
    first.assign('z', 'y')
    block.prepend(first)
    expect(printed(block)).toBe(body('z = y;', 'a = b;'))
    expect(() => block.rollback({ position: 5 })).toThrow('Rollback past the end')
    expect(block.isEmpty()).toBe(false)
    expect(newBlock().isEmpty()).toBe(true)
  })

  it('finds uses of a binding anywhere in the statements', () => {
    const block = newBlock()
    block.let('declared', invoke('make', 'source'))
    block.when(
      invoke('c', borrow('borrowed')),
      (then) => then.loop(isFalse(invoke('w', 'condition')), (body) => body.assign('t', 'v')),
      (otherwise) => otherwise.let('u', cloned('receiver')),
    )
    block.declare('typed', 'TextValue', invoke('callee'))
    for (const name of ['source', 'borrowed', 'condition', 't', 'v', 'receiver', 'callee', 'make'])
      expect(block.references(name), name).toBe(true)
    for (const name of ['declared', 'u', 'typed', 'sourc', 'source_0'])
      expect(block.references(name), name).toBe(false)
    expect(() => block.references('a b')).toThrow('Invalid Rust binding')
  })

  it('builds a public entry function', () => {
    const statements = newBlock()
    const value = statements.bind('value', invoke('f', 'input_a'))
    expect(
      printItem(
        entryFunction(
          'evaluate_check',
          [
            { name: 'input_a', type: 'Int4Value' },
            { name: 'input_b', type: 'BoolValue' },
          ],
          'CheckOutcome',
          statements.statements(),
          invoke('check_from_bool', value),
        ),
      ),
    ).toBe(
      [
        'pub fn evaluate_check(input_a: Int4Value, input_b: BoolValue) -> CheckOutcome {',
        '    let value_0 = f(input_a);',
        '    check_from_bool(value_0)',
        '}',
      ].join('\n'),
    )
    expect(() => entryFunction('f', [{ name: 'a', type: '&mut T' }], 'T', [], 'a')).toThrow(
      'Invalid Rust type',
    )
  })
  it('drops the locals an entry only stores into, and what only they read', () => {
    const statements = newBlock()
    const value = statements.bind('value', invoke('f', 'input_a'))
    const code = statements.bind('code', invoke('g', 'input_a'))
    statements.declare('requirement', 'i32', invoke('h', code))
    statements.when(value, (then) => then.assign('requirement', int(2)))
    expect(
      printItem(
        entryFunction(
          'evaluate_check',
          [{ name: 'input_a', type: 'Int4Value' }],
          'CheckOutcome',
          statements.statements(),
          invoke('check_from_bool', value),
        ),
      ),
    ).toBe(
      [
        'pub fn evaluate_check(input_a: Int4Value) -> CheckOutcome {',
        '    let value_0 = f(input_a);',
        '    if value_0.clone() {};',
        '    check_from_bool(value_0)',
        '}',
      ].join('\n'),
    )
  })
})
