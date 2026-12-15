package transpiler

import (
	"encoding/json"
	"go/parser"
	"go/token"
	"reflect"
	"strings"
	"testing"
)

func TestNamesKeepFieldVisibilityByOwner(t *testing.T) {
	indexType := &node{Kind: "path", Segments: []string{"usize"}}
	publicType := &node{Kind: "path", Segments: []string{"PublicSpan"}}
	privateType := &node{Kind: "path", Segments: []string{"PrivateSpan"}}
	document := document{
		SchemaVersion: 1,
		Items: []*node{
			{Kind: "struct", NodeDetail: &NodeDetail{Visibility: "public", Name: "PublicSpan", Fields: []field{{Name: "shared_name", Visibility: "public", Type: indexType}}}},
			{Kind: "struct", NodeDetail: &NodeDetail{Visibility: "private", Name: "PrivateSpan", Fields: []field{{Name: "shared_name", Visibility: "private", Type: indexType}}}},
			{Kind: "function", NodeDetail: &NodeDetail{Visibility: "public", Name: "read_public", Parameters: []parameter{{Name: "input_value", Type: publicType}}, ReturnType: indexType, Body: []*node{{Kind: "expression", Value: &node{Kind: "field", NodeDetail: &NodeDetail{Base: &node{Kind: "path", Segments: []string{"input_value"}}, Member: "shared_name"}}}}}},
			{Kind: "function", NodeDetail: &NodeDetail{Visibility: "private", Name: "read_private", Parameters: []parameter{{Name: "input_value", Type: privateType}}, ReturnType: indexType, Body: []*node{{Kind: "expression", Value: &node{Kind: "field", NodeDetail: &NodeDetail{Base: &node{Kind: "path", Segments: []string{"input_value"}}, Member: "shared_name"}}}}}},
		},
	}
	input, err := json.Marshal(document)
	if err != nil {
		t.Fatal(err)
	}
	output, err := Transpile(input)
	if err != nil {
		t.Fatal(err)
	}
	for _, expected := range []string{
		"type PublicSpan struct {\n\tSharedName int",
		"type privateSpan struct {\n\tsharedName int",
		"func ReadPublic(inputValue PublicSpan) int",
		"func readPrivate(inputValue privateSpan) int",
		"return inputValue.SharedName",
		"return inputValue.sharedName",
	} {
		if !strings.Contains(string(output), expected) {
			t.Errorf("generated Go is missing %q", expected)
		}
	}
}

func TestSplitModuleReferencesPreserveShadowedLocals(t *testing.T) {
	indexType := &node{Kind: "path", Segments: []string{"usize"}}
	scalarType := &node{Kind: "path", Segments: []string{"Scalar"}}
	integer := func(value string) *node { return &node{Kind: "integer", Digits: value} }
	document := document{SchemaVersion: 1, Items: []*node{
		{Kind: "struct", NodeDetail: &NodeDetail{Module: "checkruntime", Visibility: "public", Name: "Scalar", Fields: []field{{Name: "value", Visibility: "public", Type: indexType}}}},
		{Kind: "function", NodeDetail: &NodeDetail{Module: "regex_engine", Visibility: "public", Name: "count", ReturnType: indexType, Body: []*node{
			{Kind: "expression", Value: integer("9")},
		}}},
		{Kind: "function", NodeDetail: &NodeDetail{Module: "pg_catalog", Visibility: "public", Name: "read_count", Parameters: []parameter{{Name: "input", Type: scalarType}}, ReturnType: indexType, Body: []*node{
			{Kind: "local", Binding: binding{Name: "count"}, Type: indexType, Initializer: integer("2")},
			{Kind: "expression", Value: &node{Kind: "path", Segments: []string{"count"}}},
		}}},
		{Kind: "function", NodeDetail: &NodeDetail{Module: "pg_catalog", Visibility: "public", Name: "call_count", ReturnType: indexType, Body: []*node{
			{Kind: "expression", Value: &node{Kind: "call", Callee: &node{Kind: "path", Segments: []string{"count"}}}},
		}}},
	}}
	input, err := json.Marshal(document)
	if err != nil {
		t.Fatal(err)
	}
	output, err := TranspileWithOptions(input, Options{Split: true, SchemaImportPath: "splitchecks/pg_catalog"})
	if err != nil {
		t.Fatal(err)
	}
	var files map[string]string
	if err := json.Unmarshal(output, &files); err != nil {
		t.Fatal(err)
	}
	for _, expected := range []string{"count := 2", "return count", "return regexengine.Count()", "func ReadCount(input checkruntime.Scalar) int"} {
		if !strings.Contains(files["operations"], expected) {
			t.Errorf("generated Go is missing %q", expected)
		}
	}
	if strings.Contains(files["operations"], "regexengine.Count :=") {
		t.Fatal("local binding was qualified as a module reference")
	}
}

func TestVectorElementCopyDetectionAcceptsBorrowedFields(t *testing.T) {
	pointType := &node{Kind: "path", Segments: []string{"Point"}}
	document := document{SchemaVersion: 1, Items: []*node{
		{Kind: "struct", NodeDetail: &NodeDetail{Visibility: "public", Name: "Point", Derives: []string{"Clone", "Copy"}, Fields: []field{
			{Name: "x", Visibility: "public", Type: &node{Kind: "path", Segments: []string{"i32"}}},
		}}},
		{Kind: "struct", NodeDetail: &NodeDetail{Visibility: "private", Name: "Description", Fields: []field{
			{Name: "message", Visibility: "private", Type: &node{Kind: "reference", NodeDetail: &NodeDetail{Inner: &node{Kind: "path", Segments: []string{"str"}}}}},
		}}},
		{Kind: "struct", NodeDetail: &NodeDetail{Visibility: "private", Name: "Points", Derives: []string{"Clone"}, Fields: []field{
			{Name: "values", Visibility: "private", Type: &node{Kind: "path", Segments: []string{"Vec"}, NodeDetail: &NodeDetail{TypeArguments: []*node{pointType}}}},
		}}},
	}}
	input, err := json.Marshal(document)
	if err != nil {
		t.Fatal(err)
	}
	output, err := TranspileWithOptions(input, Options{ImmutableValueTypes: []string{"Point"}})
	if err != nil {
		t.Fatal(err)
	}
	for _, expected := range []string{"message string", "func CopyPoint(value Point) Point", "values []Point", "CopyPoint"} {
		if !strings.Contains(string(output), expected) {
			t.Errorf("generated Go is missing %q", expected)
		}
	}
}

func splitTranspile(t *testing.T, items []*node) error {
	t.Helper()
	input, err := json.Marshal(document{SchemaVersion: 1, Items: items})
	if err != nil {
		t.Fatal(err)
	}
	_, err = TranspileWithOptions(input, Options{Split: true, SchemaImportPath: "splitchecks/pg_catalog"})
	return err
}

func TestSplitNamesRejectCollisionsInsteadOfReplacing(t *testing.T) {
	indexType := &node{Kind: "path", Segments: []string{"usize"}}
	constant := func(module, name string) *node {
		return &node{Kind: "function", NodeDetail: &NodeDetail{Module: module, Visibility: "public", Name: name, ReturnType: indexType, Body: []*node{
			{Kind: "expression", Value: &node{Kind: "integer", Digits: "1"}},
		}}}
	}
	err := splitTranspile(t, []*node{constant("checkruntime", "shared_name"), constant("pg_catalog", "shared_name")})
	if err == nil || !strings.Contains(err.Error(), "SharedName is declared by both checkruntime::shared_name and pg_catalog::shared_name") {
		t.Fatalf("expected a collision error, got %v", err)
	}
	err = splitTranspile(t, []*node{constant("checkruntime", "checked_index")})
	if err == nil || !strings.Contains(err.Error(), "CheckedIndex is declared by both langruntime::prelude") {
		t.Fatalf("expected a collision with the prelude, got %v", err)
	}
}

func TestSplitReferencesNeedDeclaredExports(t *testing.T) {
	indexType := &node{Kind: "path", Segments: []string{"usize"}}
	err := splitTranspile(t, []*node{
		{Kind: "function", NodeDetail: &NodeDetail{Module: "checkruntime", Visibility: "private", Name: "hidden", ReturnType: indexType, Body: []*node{
			{Kind: "expression", Value: &node{Kind: "integer", Digits: "1"}},
		}}},
		{Kind: "function", NodeDetail: &NodeDetail{Module: "pg_catalog", Visibility: "public", Name: "reveal", ReturnType: indexType, Body: []*node{
			{Kind: "expression", Value: &node{Kind: "call", Callee: &node{Kind: "path", Segments: []string{"hidden"}}}},
		}}},
	})
	if err == nil || !strings.Contains(err.Error(), "hidden is referenced from another package but declared unexported in checkruntime") {
		t.Fatalf("expected an unexported reference error, got %v", err)
	}
}

func splitDocument(items ...*node) *document { return &document{SchemaVersion: 1, Items: items} }

func TestDeclarationsCarryWhatTheyReach(t *testing.T) {
	indexType := &node{Kind: "path", Segments: []string{"usize"}}
	call := func(name string, arguments ...*node) *node {
		return &node{Kind: "expression", Value: &node{Kind: "call", Callee: &node{Kind: "path", Segments: []string{name}}, Arguments: arguments}}
	}
	function := func(module, file, name string, body ...*node) *node {
		return &node{Kind: "function", NodeDetail: &NodeDetail{Module: module, SourceFile: file, Visibility: "public", Name: name, ReturnType: indexType, Body: body}}
	}
	one := &node{Kind: "expression", Value: &node{Kind: "integer", Digits: "1"}}
	output, err := transpileDocument(splitDocument(
		&node{Kind: "enum", NodeDetail: &NodeDetail{Module: "checkruntime", SourceFile: "values.rs", Visibility: "public", Name: "State", Variants: []variant{{Name: "Set"}, {Name: "Unset"}}}},
		function("checkruntime", "values.rs", "count", one),
		function("pg_catalog", "operations.rs", "shadow",
			&node{Kind: "local", Binding: binding{Name: "count"}, Type: indexType, Initializer: one.Value},
			&node{Kind: "expression", Value: &node{Kind: "path", Segments: []string{"count"}}}),
		function("pg_catalog", "operations.rs", "recount", call("count")),
	), Options{Split: true, SchemaImportPath: "example.com/pg_catalog", EmitDeclarations: true})
	if err != nil {
		t.Fatal(err)
	}
	var result struct{ Declarations []Declaration }
	if err := json.Unmarshal(output, &result); err != nil {
		t.Fatal(err)
	}
	found := make(map[string]Declaration)
	for _, declaration := range result.Declarations {
		for _, name := range declaration.Names {
			if _, ok := found[name]; ok {
				t.Errorf("%s is declared twice", name)
			}
			found[name] = declaration
		}
	}
	for _, expected := range []struct {
		name, owner, file, references, imports, source string
	}{
		{"StateSet", "checkruntime", "values.rs", "StateKind", "", "const (\n\tStateSet StateKind = iota\n\tStateUnset\n)"},
		{"State", "checkruntime", "values.rs", "StateKind", "", "type State struct {\n\tKind StateKind\n}"},
		{"Shadow", "pg_catalog", "operations.rs", "", "", "func Shadow() int {\n\tcount := 1\n\treturn count\n}"},
		{"Recount", "pg_catalog", "operations.rs", "Count", "", "func Recount() int {\n\treturn checkruntime.Count()\n}"},
		{"F64Abs", "langruntime", "", "", "math", "func F64Abs(value float64) float64 { return math.Abs(value) }"},
		{"KernelDigitsFactorial", "langruntime", "", "kernelDigitsFromText", "math/big", ""},
	} {
		actual := found[expected.name]
		if actual.Package != expected.owner || actual.File != expected.file ||
			strings.Join(actual.References, " ") != expected.references ||
			strings.Join(actual.Imports, " ") != expected.imports ||
			(expected.source != "" && actual.Source != expected.source) {
			t.Errorf("unexpected declaration of %s: %+v", expected.name, actual)
		}
	}
	if strings.Join(found["StateUnset"].Names, " ") != "StateSet StateUnset" {
		t.Errorf("a counting constant group was divided: %v", found["StateUnset"].Names)
	}
}

func TestDeclarationsRefuseWhatNamesDoNotReach(t *testing.T) {
	for source, expected := range map[string]string{
		"package p\ntype V int\nfunc (V) String() string { return \"\" }": "reached without its name",
		"package p\nfunc init() {}":                                       "takes effect without being named",
		"package p\nvar _ = panic":                                        "takes effect without being named",
		"package p\nimport . \"math\"":                                    "hides which names",
	} {
		files := token.NewFileSet()
		file, err := parser.ParseFile(files, "p.go", source, 0)
		if err != nil {
			t.Fatal(err)
		}
		_, err = moduleDeclarations(files, file, "p", make([]string, len(file.Decls)), nil)
		if err == nil || !strings.Contains(err.Error(), expected) {
			t.Errorf("%s: %v", source, err)
		}
	}
}

func TestDecodesTheTreeAsEncodingJSONDoes(t *testing.T) {
	type tagged struct {
		AST     *document `json:"ast"`
		Options Options   `json:"options"`
	}
	for _, input := range []string{
		`{"ast":{"schemaVersion":1,"modules":[{"name":"checks","dependencies":[]},{"name":"x","dependencies":null}],"items":[null,` +
			`{"kind":"function","name":"fé😀\ud800x\"\\\/\b\f\n\r\t","visibility":"public","derives":[],"parameters":[{"name":"a","mutable":true,"type":{"kind":"path","segments":["Vec"],"typeArguments":[{"kind":"path","segments":["char",null]}]}}],` +
			`"returnType":null,"body":[{"kind":"local","binding":{"name":"b","mutable":false},"initializer":{"kind":"integer","digits":"-1","integerType":"i64"},"semicolon":true},` +
			`{"kind":"expression","value":{"kind":"if-let","payloadBinding":null,"source":{"kind":"path","segments":["s"]},"body":[],"elseBody":[]}},` +
			`{"kind":"expression","value":{"kind":"if","condition":{"kind":"boolean","state":true},"body":[],"elseBody":null,"payloadBinding":"p"}}]},` +
			`{"kind":"enum","name":"E","variants":[{"name":"A","payload":null},{"name":"B","payload":{"kind":"path","segments":["u8"]}}],"fields":[]},` +
			`{"kind":"struct","name":"S","fields":[{"name":"n","visibility":"private","type":{"kind":"path","segments":["i64"]},"value":null}],"inner":null}]},` +
			`"options":{"immutableValueTypes":["S"],"split":true,"schemaImportPath":"p/pg_catalog","runtimeFacts":{"declarers":{"A":"checkruntime::a"},"vectorElements":["S"]}}}`,
		`{"ast":null,"options":{"immutableValueTypes":null}}`,
		"{\"ast\":{\"schemaVersion\":1,\"items\":[{\"kind\":\"string\",\"text\":\"\xff\xfeok\"}]},\"options\":{}}",
	} {
		var expected tagged
		decoder := json.NewDecoder(strings.NewReader(input))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&expected); err != nil {
			t.Fatal(err)
		}
		actual, err := decodeConfigured([]byte(input))
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(expected.AST, actual.AST) || !reflect.DeepEqual(expected.Options, actual.Options) {
			got, _ := json.Marshal(actual.AST)
			want, _ := json.Marshal(expected.AST)
			t.Fatalf("decoded %s\nwant %s", got, want)
		}
	}
	for _, input := range []string{
		`{"ast":{"schemaVersion":1,"items":[{"kind":"path","unknown":1}]}}`,
		`{"ast":{"schemaVersion":1,"items":[{"kind":1}]}}`,
		`{"ast":{"schemaVersion":1,"items":[{"kind":"path","binding":{"name":"a","other":true}}]}}`,
		`{"ast":{"schemaVersion":1},"options":{"unknown":true}}`,
		`{"ast":{"schemaVersion":1,"items":[{"kind":"string","text":"a` + "\x01" + `"}]}}`,
		`{"other":{}}`,
	} {
		if _, err := decodeConfigured([]byte(input)); err == nil {
			t.Fatalf("decoded %s", input)
		}
	}
}
