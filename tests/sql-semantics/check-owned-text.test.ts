import { describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createContext, runInContext } from 'node:vm'
import ts from 'typescript'
import {
  transpileCheckRust,
  transpileCheckRustFiles,
  transpileCheckRustTypescriptFiles,
} from '../../src/codegen/shared/check-rust-transpile.js'

const source = `#[derive(Clone, PartialEq, Eq)]
pub enum TextValue { Null, Value(String) }
pub fn evaluate_check_build(input: TextValue) -> TextValue {
    let saved = input.clone();
    if let TextValue::Value(text) = saved {
        let mut output = text;
        output.push('😀');
        output.push_str("é");
        let borrow = output.as_str();
        let chars: Vec<char> = borrow.chars().collect();
        if chars.len() == 3 { return TextValue::Value(output); }
    }
    input
}
pub fn empty() -> String { let mut value = String::new(); value.push('é'); value }
pub fn owned(value: &str) -> String { value.to_owned() }
`

// Let @vitest/runner's 100 ms throttled onTaskUpdate flush and receive its IPC reply before
// long synchronous character scans block the worker past birpc's 60 s RPC timeout.
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const answered = async () => {
  await delay(150)
  await delay(150)
}

describe('CHECK owned text dialect', () => {
  it('builds Unicode text without copying public immutable wrappers', async () => {
    const generated = transpileCheckRust(source)
    expect(generated.typescript).not.toContain('copyTextValue')
    expect(generated.go).not.toContain('copyTextValue')
    expect(generated.typescript).toContain('readonly value: string')
    const context = createContext({ exports: {} })
    runInContext(
      ts.transpileModule(generated.typescript, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      }).outputText,
      context,
    )
    const functions = context.exports as {
      evaluateCheckBuild(input: { kind: string; value: string }): { value: string }
      empty(): string
      owned(value: string): string
    }
    const input = { kind: 'Value', value: 'a' }
    expect(functions.evaluateCheckBuild(input).value).toBe('a😀é')
    expect(input.value).toBe('a')
    expect(functions.empty()).toBe('é')
    expect(functions.owned('😀')).toBe('😀')
    const directory = await mkdtemp(join(tmpdir(), 'pgsid-owned-text-'))
    const run = promisify(execFile)
    try {
      await writeFile(join(directory, 'runtime.go'), generated.go)
      await writeFile(join(directory, 'go.mod'), 'module ownedtext\n\ngo 1.25\n')
      await writeFile(
        join(directory, 'runtime_test.go'),
        `package generated
import "testing"
func TestOwned(t *testing.T) {
 input := TextValue{Kind: TextValueValue, Value: "a"}
 if EvaluateCheckBuild(input).Value != "a😀é" || input.Value != "a" || Empty() != "é" || Owned("😀") != "😀" { t.Fatal("owned text") }
}`,
      )
      await writeFile(
        join(directory, 'text.rs'),
        source +
          `
#[test] fn owned_text() {
 let input = TextValue::Value("a".to_owned());
 assert!(evaluate_check_build(input.clone()) == TextValue::Value("a😀é".to_owned()));
 assert!(input == TextValue::Value("a".to_owned()));
 assert_eq!(empty(), "é"); assert_eq!(owned("😀"), "😀");
}`,
      )
      await run('go', ['test', './...'], { cwd: directory })
      await run('rustc', ['--test', join(directory, 'text.rs'), '-o', join(directory, 'text')])
      await run(join(directory, 'text'), [])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  it('buffers large XML-sized strings and preserves snapshots, reassignment and scoped builders', async () => {
    const buffered = `
fn append_owned(mut input: String) -> String {
    input.push('😊');
    input
}
pub fn evaluate_check_many(byte: usize) -> String {
    let mut output = String::new();
    let mut index: usize = 0;
    while index < byte { output.push('a'); index += 1; }
    output
}
pub fn evaluate_check_snapshots(reset: bool) -> bool {
    let mut text = "a".to_owned();
    let original = text.clone();
    text.push('é');
    let second = text.clone();
    text.push_str("😊");
    if reset {
        let mut text = "inner".to_owned();
        text.push('é');
        if text != "inneré" { return false; }
    }
    let expanded = append_owned(text.clone());
    text = "replaced".to_owned();
    text.push('!');
    original == "a" && second == "aé" && expanded == "aé😊😊" && text == "replaced!"
}
`
    const generated = transpileCheckRust(buffered)
    const context = createContext({ exports: {} })
    runInContext(
      ts.transpileModule(generated.typescript, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      }).outputText,
      context,
    )
    const functions = context.exports as {
      evaluateCheckMany(count: number): string
      evaluateCheckSnapshots(reset: boolean): boolean
    }
    expect(functions.evaluateCheckMany(1500000)).toBe('a'.repeat(1500000))
    expect(functions.evaluateCheckSnapshots(true)).toBe(true)
    expect(functions.evaluateCheckSnapshots(false)).toBe(true)
    const directory = await mkdtemp(join(tmpdir(), 'pgsid-text-buffer-'))
    const run = promisify(execFile)
    try {
      await writeFile(join(directory, 'runtime.go'), generated.go)
      await writeFile(join(directory, 'go.mod'), 'module textbuffer\n\ngo 1.25\n')
      await writeFile(
        join(directory, 'runtime_test.go'),
        `package generated
import ("strings"; "testing")
func TestTextBuffer(t *testing.T) {
 if EvaluateCheckMany(1500000) != strings.Repeat("a", 1500000) { t.Fatal("large XML text") }
 if !EvaluateCheckSnapshots(true) || !EvaluateCheckSnapshots(false) { t.Fatal("string snapshots") }
}`,
      )
      await writeFile(
        join(directory, 'text.rs'),
        buffered +
          `
#[test] fn buffer() {
 assert_eq!(evaluate_check_many(1500000), "a".repeat(1500000));
 assert!(evaluate_check_snapshots(true)); assert!(evaluate_check_snapshots(false));
}`,
      )
      await run('rustc', ['--test', join(directory, 'text.rs'), '-o', join(directory, 'text')])
      await run(join(directory, 'text'), [])
      await run('go', ['test', '-timeout', '15s', './...'], { cwd: directory, timeout: 25000 })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 40000)
  // Characters read only by their count and by position are read from the text itself, so a text
  // with more characters than the engine's longest array is read whole; characters that go
  // anywhere else stay an array. A text appended a character at a time holds a string a block.
  it('reads a text’s characters by position from the text and builds text a block at a time', async () => {
    await answered()
    const source = `
pub fn evaluate_check_octets(value: &str) -> i64 {
    let characters: Vec<char> = value.chars().collect();
    let mut size: i64 = 0i64;
    let mut index: usize = 0;
    while index < characters.len() {
        let code = characters[index] as i32;
        let mut width: i64 = 1i64;
        if code >= 128 { width = 2i64; }
        if code >= 2048 { width = 3i64; }
        if code >= 65536 { width = 4i64; }
        size = size + width;
        index += 1;
    }
    size
}
pub fn evaluate_check_reversed(value: &str) -> String {
    let characters: Vec<char> = value.chars().collect();
    let mut output = String::new();
    let mut index = characters.len();
    while index > 0 { index = index - 1; output.push(characters[index]); }
    output
}
fn counted(characters: Vec<char>) -> i64 { let size = characters.len() as i32; size as i64 }
pub fn evaluate_check_passed(value: &str) -> i64 {
    let characters: Vec<char> = value.chars().collect();
    counted(characters)
}
`
    const generated = transpileCheckRust(source)
    // Run as a function's body, whose declarations are its own, where a context's globals would
    // make each call of the runtime a global lookup too slow for these lengths.
    const functions = {} as {
      evaluateCheckOctets(value: string): bigint
      evaluateCheckReversed(value: string): string
      evaluateCheckPassed(value: string): bigint
    }
    new Function(
      'exports',
      ts.transpileModule(generated.typescript, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      }).outputText,
    )(functions)
    expect(functions.evaluateCheckOctets('aé€😀')).toBe(10n)
    expect(functions.evaluateCheckReversed('aé€😀')).toBe('😀€éa')
    expect(functions.evaluateCheckPassed('aé€😀')).toBe(4n)
    // More characters than the engine's longest array holds, one code unit each and not.
    expect(() => Array.from('é'.repeat(150_000_000))).toThrow(RangeError)
    expect(functions.evaluateCheckOctets('é'.repeat(150_000_000))).toBe(300_000_000n)
    expect(functions.evaluateCheckOctets('😀'.repeat(150_000_000))).toBe(600_000_000n)
    expect(functions.evaluateCheckPassed('é'.repeat(150_000_000))).toBe(150_000_000n)
    const reversed = functions.evaluateCheckReversed('ab'.repeat(60_000_000))
    expect(reversed.length).toBe(120_000_000)
    expect(reversed.startsWith('baba') && reversed.endsWith('baba')).toBe(true)
  }, 120_000)
  // Characters handed whole to another place (a parameter, a local, a struct's field) keep the
  // view where every place they reach reads them only by their count and by position; such a
  // place takes an array as well. Characters handed to a local pushed to become a vector of its
  // own, and characters that reach a place written at a position stay an array.
  it('reads characters handed to places that read them by position from the text', async () => {
    await answered()
    const source = `
#[derive(Clone)]
struct Scan { chars: Vec<char>, start: usize }
fn counted(characters: Vec<char>) -> i64 { let size = characters.len() as i32; size as i64 }
fn letters(scan: &Scan) -> i64 {
    let mut size: i64 = 0i64;
    let mut at = scan.start;
    while at < scan.chars.len() { if scan.chars[at] != ' ' { size = size + 1i64; } at += 1; }
    size
}
fn grown(characters: Vec<char>) -> i64 {
    let mut more = characters;
    more.push('x');
    let size = more.len() as i32;
    size as i64
}
fn rewritten(characters: Vec<char>) -> i64 {
    let mut more = characters;
    more[0] = 'x';
    let size = more.len() as i32;
    size as i64
}
pub fn evaluate_check_assigned(value: &str) -> i64 {
    let characters: Vec<char> = value.chars().collect();
    let other = characters;
    counted(other)
}
pub fn evaluate_check_kept(value: &str) -> i64 {
    let scan = Scan { chars: value.chars().collect(), start: 0 };
    let copy = scan.clone();
    letters(&copy) + counted(scan.chars)
}
pub fn evaluate_check_built(value: &str) -> i64 {
    let mut built: Vec<char> = Vec::new();
    built.push('a');
    counted(built)
}
pub fn evaluate_check_grown(value: &str) -> i64 {
    let characters: Vec<char> = value.chars().collect();
    grown(characters)
}
pub fn evaluate_check_rewritten(value: &str) -> i64 {
    let characters: Vec<char> = value.chars().collect();
    rewritten(characters)
}
`
    const generated = transpileCheckRust(source)
    const functions = {} as {
      evaluateCheckAssigned(value: string): bigint
      evaluateCheckKept(value: string): bigint
      evaluateCheckBuilt(value: string): bigint
      evaluateCheckGrown(value: string): bigint
      evaluateCheckRewritten(value: string): bigint
    }
    new Function(
      'exports',
      ts.transpileModule(generated.typescript, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      }).outputText,
    )(functions)
    expect(functions.evaluateCheckAssigned('aé€😀')).toBe(4n)
    expect(functions.evaluateCheckKept('a é😀')).toBe(7n)
    expect(functions.evaluateCheckBuilt('')).toBe(1n)
    expect(functions.evaluateCheckGrown('ab')).toBe(3n)
    expect(functions.evaluateCheckRewritten('ab')).toBe(2n)
    // A few hundred million characters, more than the engine's longest array holds.
    const spaced = 'é '.repeat(150_000_000)
    expect(() => Array.from(spaced)).toThrow(RangeError)
    expect(functions.evaluateCheckAssigned(spaced)).toBe(300_000_000n)
    expect(functions.evaluateCheckKept(spaced)).toBe(450_000_000n)
    expect(functions.evaluateCheckKept('😀'.repeat(150_000_000))).toBe(300_000_000n)
    expect(functions.evaluateCheckGrown(spaced)).toBe(300_000_001n)
    expect(() => functions.evaluateCheckRewritten(spaced)).toThrow(
      'more characters than the longest array',
    )
  }, 240_000)
  // Characters a public or crate-visible struct or function holds are read from the text or a
  // vector where everything that reads them reads them by position, since every reader is
  // translated with them; a local pushed to holds a vector that takes over a vector it is handed
  // and copies a view or an array, and a clone copies a vector. A public function checks the
  // characters a caller hands it.
  it('reads characters held by public places and pushed to past the engine’s longest array', async () => {
    const source = `
#[derive(Clone)]
pub struct Arena { pub characters: Vec<char>, pub start: usize }
#[derive(Clone)]
pub enum ArenaValue { Null, Value(Arena) }
pub(crate) fn arena_letters(arena: &Arena) -> i64 {
    let mut size: i64 = 0i64;
    let mut at = arena.start;
    while at < arena.characters.len() {
        if arena.characters[at] != ' ' { size = size + 1i64; }
        at += 1;
    }
    size
}
pub(crate) fn arena_extend(input: Arena, text: &str) -> Arena {
    let mut characters = input.characters;
    let added: Vec<char> = text.chars().collect();
    let mut index: usize = 0;
    while index < added.len() { characters.push(added[index]); index += 1; }
    Arena { characters: characters, start: input.start }
}
pub fn arena_last(characters: Vec<char>) -> i32 {
    if characters.len() == 0 { return -1; }
    characters[characters.len() - 1] as i32
}
pub fn arena_from(value: &str) -> ArenaValue {
    let mut characters: Vec<char> = Vec::new();
    let source: Vec<char> = value.chars().collect();
    let mut index: usize = 0;
    while index < source.len() { characters.push(source[index]); index += 1; }
    ArenaValue::Value(Arena { characters, start: 0 })
}
pub fn evaluate_check_arena(value: &str, letters: i64, size: usize) -> i64 {
    let made = arena_from(value);
    if let ArenaValue::Value(arena) = made {
        let saved = arena.clone();
        let grown = arena_extend(arena, "😀 é");
        let copy = grown.clone();
        let regrown = arena_extend(grown, "x");
        if arena_letters(&saved) != letters || saved.characters.len() != size {
            return -1i64;
        }
        let added = (regrown.characters.len() - size) as i32;
        return (added as i64) * 1000000i64 + arena_last(copy.characters) as i64;
    }
    -2i64
}
`
    const generated = transpileCheckRust(source)
    expect(generated.typescript).toContain('characters: Characters')
    expect(generated.typescript).toContain('let characters: CharacterVector')
    const functions = {} as {
      evaluateCheckArena(value: string, letters: bigint, size: number): bigint
      arenaLast(characters: unknown): number
      arenaFrom(value: string): { value: { characters: unknown } }
    }
    new Function(
      'exports',
      ts.transpileModule(generated.typescript, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      }).outputText,
    )(functions)
    // The arena's clone keeps its characters as the arena grows by three, then one; the clone of
    // the grown arena keeps its last character, é (233), as that grows.
    expect(functions.evaluateCheckArena('a é😀', 3n, 4)).toBe(4_000_233n)
    expect(functions.evaluateCheckArena('a é😀', 3n, 5)).toBe(-1n)
    expect(functions.arenaLast(['a', '😀'])).toBe(0x1f600)
    expect(functions.arenaLast(functions.arenaFrom('aé').value.characters)).toBe(233)
    for (const forged of [['a', 'bc'], ['\ud800'], { length: 1 }])
      expect(() => functions.arenaLast(forged)).toThrow()
    const directory = await mkdtemp(join(tmpdir(), 'pgsid-public-characters-'))
    const run = promisify(execFile)
    try {
      await writeFile(join(directory, 'runtime.go'), generated.go)
      await writeFile(join(directory, 'go.mod'), 'module publiccharacters\n\ngo 1.25\n')
      await writeFile(
        join(directory, 'runtime_test.go'),
        `package generated
import "testing"
func TestArena(t *testing.T) {
 if EvaluateCheckArena("a é😀", 3, 4) != 4000233 || ArenaLast([]rune{'a', '😀'}) != 0x1f600 { t.Fatal("arena") }
}`,
      )
      await writeFile(
        join(directory, 'text.rs'),
        source +
          `
#[test] fn arena() {
 assert_eq!(evaluate_check_arena("a é😀", 3, 4), 4000233i64);
 assert_eq!(arena_last(vec!['a', '😀']), 0x1f600);
}`,
      )
      await run('go', ['test', './...'], { cwd: directory })
      await run('rustc', ['--test', join(directory, 'text.rs'), '-o', join(directory, 'text')])
      await run(join(directory, 'text'), [])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
    // A few hundred million characters pushed one at a time, one code unit each and astral.
    await answered()
    const spaced = 'é '.repeat(75_000_000)
    expect(() => Array.from(spaced)).toThrow(RangeError)
    expect(functions.evaluateCheckArena(spaced, 75_000_000n, 150_000_000)).toBe(4_000_233n)
    const astral = '😀'.repeat(140_000_000)
    expect(() => Array.from(astral)).toThrow(RangeError)
    expect(functions.evaluateCheckArena(astral, 140_000_000n, 140_000_000)).toBe(4_000_233n)
  }, 240_000)
  // A check is translated apart from the runtime it calls, so it may not hold the characters a
  // runtime struct or function holds, whether or not the runtime reads them from the text.
  it('rejects a check that reads characters the runtime holds', () => {
    const runtime = `#[derive(Clone)]
pub struct Arena { pub characters: Vec<char> }
#[derive(Clone)]
pub enum ArenaValue { Null, Value(Arena) }
pub fn arena_from(value: &str) -> ArenaValue {
    ArenaValue::Value(Arena { characters: value.chars().collect() })
}
pub fn arena_size(characters: Vec<char>) -> usize { characters.len() }`
    for (const check of [
      'pub fn evaluate_check_read(value: &str) -> bool { let made = arena_from(value); if let ArenaValue::Value(arena) = made { return arena.characters.len() > 0; } false }',
      'pub fn evaluate_check_pass(value: &str) -> bool { let characters: Vec<char> = value.chars().collect(); arena_size(characters) > 0 }',
    ]) {
      const group = {
        schemaVersion: 1 as const,
        modules: [
          {
            name: 'checkruntime',
            dependencies: [],
            files: [{ path: 'values.rs', source: runtime }],
          },
          {
            name: 'checks',
            dependencies: ['checkruntime'],
            files: [{ path: 'checks.rs', source: check }],
          },
        ],
      }
      expect(() => transpileCheckRustFiles(group), check).toThrow(
        'reads characters the runtime holds',
      )
      expect(() => transpileCheckRustTypescriptFiles(group), check).toThrow(
        'reads characters the runtime holds',
      )
    }
  })
  it('rejects mutable aggregates and unsupported string methods', () => {
    for (const rejected of [
      "pub fn f() -> String { let x = String::new(); x.push('a'); x }",
      'pub fn f() -> String { let mut x = String::new(); x.push(true); x }',
      'pub fn f(x: Vec<char>) -> Vec<char> { x.clone() }',
      '#[derive(Clone, Copy)] pub struct Value { pub text: String }',
      '#[derive(Clone)] pub struct Value { pub text: Vec<char> }',
      'pub fn f(x: String) -> usize { x.len() }',
      'pub fn f(x: char) -> String { x.to_owned() }',
      "#[derive(Clone)] pub struct Value { pub text: String } pub fn f(mut x: Value) -> Value { x.text.push('a'); x }",
    ])
      expect(() => transpileCheckRust(rejected)).toThrow()
  })
})
