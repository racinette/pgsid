import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { writeGoModule } from './go-module.js'

const run = promisify(execFile)

// What Go's own parser reads in a Go source file: the paths it imports, its top-level functions,
// the fields of each struct type it declares with each field's type as go/printer prints it, and
// every package-qualified name it refers to.
export interface GoDeclarations {
  imports: string[]
  functions: string[]
  structs: Record<string, Record<string, string>>
  qualified: string[]
}

const reader = `package main

import (
	"bytes"
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/printer"
	"go/token"
	"os"
	"strconv"
)

type declarations struct {
	Imports   []string                     \`json:"imports"\`
	Functions []string                     \`json:"functions"\`
	Structs   map[string]map[string]string \`json:"structs"\`
	Qualified []string                     \`json:"qualified"\`
}

func main() {
	read := []declarations{}
	for _, path := range os.Args[1:] {
		files := token.NewFileSet()
		file, err := parser.ParseFile(files, path, nil, 0)
		if err != nil {
			panic(err)
		}
		found := declarations{Imports: []string{}, Functions: []string{}, Structs: map[string]map[string]string{}, Qualified: []string{}}
		for _, spec := range file.Imports {
			imported, err := strconv.Unquote(spec.Path.Value)
			if err != nil {
				panic(err)
			}
			found.Imports = append(found.Imports, imported)
		}
		for _, declaration := range file.Decls {
			switch declared := declaration.(type) {
			case *ast.FuncDecl:
				if declared.Recv == nil {
					found.Functions = append(found.Functions, declared.Name.Name)
				}
			case *ast.GenDecl:
				for _, spec := range declared.Specs {
					named, ok := spec.(*ast.TypeSpec)
					if !ok {
						continue
					}
					structure, ok := named.Type.(*ast.StructType)
					if !ok {
						continue
					}
					fields := map[string]string{}
					for _, field := range structure.Fields.List {
						var printed bytes.Buffer
						if err := printer.Fprint(&printed, files, field.Type); err != nil {
							panic(err)
						}
						for _, name := range field.Names {
							fields[name.Name] = printed.String()
						}
					}
					found.Structs[named.Name.Name] = fields
				}
			}
		}
		seen := map[string]bool{}
		ast.Inspect(file, func(node ast.Node) bool {
			selector, ok := node.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			if qualifier, ok := selector.X.(*ast.Ident); ok {
				name := qualifier.Name + "." + selector.Sel.Name
				if !seen[name] {
					seen[name] = true
					found.Qualified = append(found.Qualified, name)
				}
			}
			return true
		})
		read = append(read, found)
	}
	if err := json.NewEncoder(os.Stdout).Encode(read); err != nil {
		panic(err)
	}
}
`

// The declarations of each source, in order, read by one run of a reader built from the standard
// library alone.
export async function goDeclarations(sources: readonly string[]): Promise<GoDeclarations[]> {
  const directory = await mkdtemp(join(tmpdir(), 'pgsid-go-declarations-'))
  try {
    await writeGoModule(directory, 'goreader')
    await writeFile(join(directory, 'main.go'), reader)
    const paths = await Promise.all(
      sources.map(async (source, index) => {
        const path = join(directory, `source-${index}.go.txt`)
        await writeFile(path, source)
        return path
      }),
    )
    const { stdout } = await run(process.env['PGSID_GO_BINARY'] ?? 'go', ['run', '.', ...paths], {
      cwd: directory,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Go declarations reader failed:\n${error.stdout}\n${error.stderr}`, {
        cause: error,
      })
    })
    return JSON.parse(stdout) as GoDeclarations[]
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
