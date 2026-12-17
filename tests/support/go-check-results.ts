import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { goValueArtifacts } from '../../src/codegen/go/nulls.js'

// The pgsid value package a check file rendered on its own names, beneath the module root the
// check file is written to: the results' types, and whatever else its inputs name.
export async function writeGoCheckValues(
  root: string,
  module: string,
  values: ReadonlySet<string>,
): Promise<void> {
  for (const artifact of goValueArtifacts(join(root, 'pgsid'), values, `${module}/pgsid`)) {
    await mkdir(dirname(artifact.path), { recursive: true })
    await writeFile(artifact.path, artifact.content)
  }
}

// Go helpers that read a generated check's result for a test in the check file's package: pgsid's
// result, which the package's exported evaluations give, or the evaluator's own, which a query
// output's checks give. Both have the methods read here, so the helpers need no import of pgsid;
// the failure's kind is told by the methods only its own type has.
export const goCheckResultHelpers = (packageName: string): string => `package ${packageName}

import "reflect"

// The check's value, whether it is not NULL, and its failure.
func resultOf(check any) (valid, value bool, failure error) {
	results := reflect.ValueOf(check).MethodByName("Result").Call(nil)
	valid, value = results[0].FieldByName("Valid").Bool(), results[0].FieldByName("V").Bool()
	failure, _ = results[1].Interface().(error)
	return valid, value, failure
}

// The result's kind: "value", or the failure's, "sql", "database" or "unsupported".
func resultKind(check any) string {
	_, _, failure := resultOf(check)
	switch failure.(type) {
	case nil:
		return "value"
	case interface{ SQLState() string }:
		return "sql"
	case interface{ Waits() []string }:
		return "database"
	case interface{ Reason() string }:
		return "unsupported"
	}
	panic("a check failure of no known kind")
}

// Whether the check is decided: a value, or the error the server raises.
func resultDecided(check any) bool {
	kind := resultKind(check)
	return kind == "value" || kind == "sql"
}

// Whether the check's value is not NULL.
func resultValid(check any) bool {
	valid, _, _ := resultOf(check)
	return valid
}

// Whether the check's value is true.
func resultTrue(check any) bool {
	valid, value, _ := resultOf(check)
	return valid && value
}

// The SQLSTATE of the error the server raises, or empty.
func resultCode(check any) string {
	_, _, failure := resultOf(check)
	if sql, ok := failure.(interface{ SQLState() string }); ok {
		return sql.SQLState()
	}
	return ""
}

// The error's message, or why the check is undecided; empty for a value.
func resultReason(check any) string {
	_, _, failure := resultOf(check)
	switch failure := failure.(type) {
	case interface{ Message() string }:
		return failure.Message()
	case interface{ Reason() string }:
		return failure.Reason()
	}
	return ""
}

// The result as a generated TypeScript check gives it, to compare the two as JSON.
func resultPlain(check any) map[string]any {
	valid, value, _ := resultOf(check)
	switch resultKind(check) {
	case "value":
		if !valid {
			return map[string]any{"ok": true, "value": nil}
		}
		return map[string]any{"ok": true, "value": value}
	case "sql":
		return map[string]any{"ok": false, "error": map[string]any{"kind": "sql", "code": resultCode(check), "message": resultReason(check)}}
	case "database":
		return map[string]any{"ok": false, "error": map[string]any{"kind": "database", "waits": append([]string{}, resultWaits(check)...), "message": resultReason(check)}}
	}
	return map[string]any{"ok": false, "error": map[string]any{"kind": "unsupported", "message": resultReason(check)}}
}

// The settings an undecided check waits on.
func resultWaits(check any) []string {
	_, _, failure := resultOf(check)
	if database, ok := failure.(interface{ Waits() []string }); ok {
		return database.Waits()
	}
	return nil
}
`

// A Go test, in the check file's package, that reads the generated check source with Go's own parser
// and requires each named constraint to be evaluated by checkRustEvaluate with a closure whose
// final return calls an evaluator entry, `evaluator.<Entry>(...)`.
export const goCheckEntryTest = (packageName: string, constraints: readonly string[]): string =>
  `package ${packageName}

import (
	"go/ast"
	"go/parser"
	"go/token"
	"strconv"
	"testing"
)

func TestCheckEntries(t *testing.T) {
	file, err := parser.ParseFile(token.NewFileSet(), "checks.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	entries := map[string]bool{}
	ast.Inspect(file, func(node ast.Node) bool {
		call, ok := node.(*ast.CallExpr)
		if !ok {
			return true
		}
		adapter, ok := call.Fun.(*ast.Ident)
		if !ok || adapter.Name != "checkRustEvaluate" || len(call.Args) != 5 {
			return true
		}
		constraint, named := call.Args[1].(*ast.BasicLit)
		evaluate, closure := call.Args[4].(*ast.FuncLit)
		if !named || !closure || len(evaluate.Body.List) == 0 {
			return true
		}
		last, returns := evaluate.Body.List[len(evaluate.Body.List)-1].(*ast.ReturnStmt)
		if !returns || len(last.Results) == 0 {
			return true
		}
		entry, calls := last.Results[0].(*ast.CallExpr)
		if !calls {
			return true
		}
		selector, selects := entry.Fun.(*ast.SelectorExpr)
		if !selects {
			return true
		}
		if module, ok := selector.X.(*ast.Ident); ok && module.Name == "evaluator" {
			name, err := strconv.Unquote(constraint.Value)
			if err != nil {
				t.Fatal(err)
			}
			entries[name] = true
		}
		return true
	})
	for _, name := range []string{${constraints.map((name) => JSON.stringify(name)).join(', ')}} {
		if !entries[name] {
			t.Errorf("%s is not evaluated by an evaluator entry", name)
		}
	}
}
`
