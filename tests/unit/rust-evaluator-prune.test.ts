import { describe, expect, it } from 'vitest'
import { rust, type RustItem } from '../../src/codegen/rust/ast.js'
import {
  outlineRustSources,
  pruneRustEvaluator,
  rustSourceItems,
} from '../../src/codegen/rust/evaluator.js'

const source = `// A leading comment.
#[derive(Clone, Copy)]
pub struct Pair {
    left: i32,
    right: i32,
}

/// Braces in literals do not end an item: "}" '}' r#"}"#.
pub fn render(pair: Pair) -> String {
    let close = '}';
    let text = "} { \\" }";
    /* a { nested /* block */ comment */
    format!("{}{}{}", close, text, r#"}"#) + &helper(pair.left)
}

fn helper(value: i32) -> String { value.to_string() }

const LIMIT: [u8; 2] = [1, 2];

pub struct Wrapped(pub Pair);

fn unused<'a>(text: &'a str) -> &'a str { text }

fn shadowed(helper: i32) -> bool { matches!(helper, LIMIT_ONE | 2) }
`

const outlined = () => outlineRustSources([source])[0]!

describe('Rust evaluator pruning', () => {
  it('outlines top-level items with the comments and attributes before them', () => {
    const items = outlined()
    expect(items.map((item) => [item.kind, item.name])).toEqual([
      ['struct', 'Pair'],
      ['fn', 'render'],
      ['fn', 'helper'],
      ['const', 'LIMIT'],
      ['struct', 'Wrapped'],
      ['fn', 'unused'],
      ['fn', 'shadowed'],
    ])
    expect(items[0]!.text.startsWith('// A leading comment.\n#[derive(Clone, Copy)]')).toBe(true)
    expect(items[1]!.text.startsWith('/// Braces in literals')).toBe(true)
    expect(items[1]!.text.endsWith('&helper(pair.left)\n}')).toBe(true)
  })

  it('reads the names an item reaches from its paths, not its bindings, fields or methods', () => {
    const [, render, helper, , , , shadowed] = outlined()
    expect(render!.references).toEqual(expect.arrayContaining(['Pair', 'String', 'helper']))
    for (const name of ['pair', 'close', 'text', 'left', 'nested'])
      expect(render!.references).not.toContain(name)
    expect(helper!.references).not.toContain('to_string')
    // A parameter shadows the function of its name; bare patterns, which may name a constant,
    // are given apart.
    expect(shadowed!.references).not.toContain('helper')
    expect(shadowed!.patterns).toEqual(['LIMIT_ONE', 'helper'])
  })

  it('keeps what the roots reach, across the modules a module depends on', () => {
    const modules = pruneRustEvaluator(
      ['checks::render'],
      [
        {
          name: 'checks',
          dependencies: ['checkruntime'],
          items: outlined().map((item) => ({ ...item, names: new Set(item.references) })),
        },
      ],
    )
    const checks = modules.find((module) => module.name === 'checks')!.source
    expect(checks).toContain('pub struct Pair')
    expect(checks).toContain('fn helper(')
    expect(checks).not.toContain('fn unused')
    expect(checks).not.toContain('LIMIT')
    expect(modules.map((module) => module.name)).toEqual(['checks'])
  })

  it('reads the names a generated item reaches from its tree', () => {
    const item: RustItem = {
      kind: 'fn',
      name: 'entry',
      parameters: [{ pattern: rust.binding('helper'), type: rust.path('Pair') }],
      result: rust.path('checkruntime', 'BoolValue'),
      body: [
        rust.let('value', rust.call(rust.ident('render'), rust.ident('helper'))),
        rust.expression(rust.method(rust.ident('value'), 'unused')),
      ],
    }
    const [generated] = rustSourceItems([item])
    expect(generated!.name).toBe('entry')
    expect([...generated!.names].sort()).toEqual(['BoolValue', 'Pair', 'checkruntime', 'render'])
  })
})
