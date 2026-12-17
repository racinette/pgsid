import ts from 'typescript'

// Every check a project may turn on beyond `strict`, declaration output among them, with the module
// settings Node's type stripping and bundlers each need. Generated code compiles under all of them at once, so a project's own
// settings never reject it.
const strictestOptions: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  noEmit: true,
  // A library build writes declarations, which must name every type an export's inferred type
  // uses.
  declaration: true,
  skipLibCheck: false,
  types: [],
  strict: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  noImplicitOverride: true,
  noImplicitReturns: true,
  noFallthroughCasesInSwitch: true,
  noUnusedLocals: true,
  noUnusedParameters: true,
  allowUnreachableCode: false,
  allowUnusedLabels: false,
  erasableSyntaxOnly: true,
  verbatimModuleSyntax: true,
  isolatedModules: true,
}

const moduleSettings: Record<string, ts.CompilerOptions> = {
  nodenext: { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext },
  bundler: { module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler },
}

// The diagnostics of compiling the files under each module setting, each naming the setting, the
// file and the line. Under `nodenext` a file is an ES module only beneath a package.json of
// `"type": "module"`.
export function strictestDiagnostics(files: readonly string[]): string[] {
  return Object.entries(moduleSettings).flatMap(([setting, options]) =>
    ts
      .getPreEmitDiagnostics(ts.createProgram(files, { ...strictestOptions, ...options }))
      .map((diagnostic) => {
        const at =
          diagnostic.file && diagnostic.start !== undefined
            ? `${diagnostic.file.fileName}:${diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1}: `
            : ''
        return `${setting}: ${at}${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`
      }),
  )
}
