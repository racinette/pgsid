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

// Go helpers that read a generated check's result for a test in the check file's package. The
// failure's kind is told by the methods only its own type has, so the helpers need no import.
export const goCheckResultHelpers = (packageName: string): string => `package ${packageName}

// The result's kind: "value", or the failure's, "sql", "database" or "unsupported".
func resultKind(check CheckEvaluation) string {
	_, failure := check.Result()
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
func resultDecided(check CheckEvaluation) bool {
	kind := resultKind(check)
	return kind == "value" || kind == "sql"
}

// Whether the check's value is not NULL.
func resultValid(check CheckEvaluation) bool {
	value, _ := check.Result()
	return value.Valid
}

// Whether the check's value is true.
func resultTrue(check CheckEvaluation) bool {
	value, _ := check.Result()
	return value.Valid && value.V
}

// The SQLSTATE of the error the server raises, or empty.
func resultCode(check CheckEvaluation) string {
	_, failure := check.Result()
	if sql, ok := failure.(interface{ SQLState() string }); ok {
		return sql.SQLState()
	}
	return ""
}

// The error's message, or why the check is undecided; empty for a value.
func resultReason(check CheckEvaluation) string {
	_, failure := check.Result()
	switch failure := failure.(type) {
	case interface{ Message() string }:
		return failure.Message()
	case interface{ Reason() string }:
		return failure.Reason()
	}
	return ""
}

// The result as a generated TypeScript check gives it, to compare the two as JSON.
func resultPlain(check CheckEvaluation) map[string]any {
	value, _ := check.Result()
	switch resultKind(check) {
	case "value":
		if !value.Valid {
			return map[string]any{"ok": true, "value": nil}
		}
		return map[string]any{"ok": true, "value": value.V}
	case "sql":
		return map[string]any{"ok": false, "error": map[string]any{"kind": "sql", "code": resultCode(check), "message": resultReason(check)}}
	case "database":
		return map[string]any{"ok": false, "error": map[string]any{"kind": "database", "waits": append([]string{}, resultWaits(check)...), "message": resultReason(check)}}
	}
	return map[string]any{"ok": false, "error": map[string]any{"kind": "unsupported", "message": resultReason(check)}}
}

// The settings an undecided check waits on.
func resultWaits(check CheckEvaluation) []string {
	_, failure := check.Result()
	if database, ok := failure.(interface{ Waits() []string }); ok {
		return database.Waits()
	}
	return nil
}
`
