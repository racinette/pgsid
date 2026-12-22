package transpiler

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/format"
	"go/parser"
	"go/token"
	"io"
	"reflect"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

type node struct {
	stringBuilder bool
	Kind          string   `json:"kind"`
	Type          *node    `json:"type"`
	Value         *node    `json:"value"`
	Digits        string   `json:"digits"`
	Boolean       bool     `json:"state"`
	Left          *node    `json:"left"`
	Right         *node    `json:"right"`
	Receiver      *node    `json:"receiver"`
	Callee        *node    `json:"callee"`
	Initializer   *node    `json:"initializer"`
	Arguments     []*node  `json:"arguments"`
	Segments      []string `json:"segments"`
	Method        string   `json:"method"`
	Semicolon     bool     `json:"semicolon"`
	Binding       binding  `json:"binding"`
	*NodeDetail
}

// NodeDetail holds fields that few syntax nodes carry, so most nodes stay small.
type NodeDetail struct {
	Module         string      `json:"module,omitempty"`
	SourceFile     string      `json:"sourceFile,omitempty"`
	Name           string      `json:"name"`
	Visibility     string      `json:"visibility"`
	Kernel         bool        `json:"kernel,omitempty"`
	Derives        []string    `json:"derives"`
	ReturnType     *node       `json:"returnType"`
	TargetType     *node       `json:"targetType"`
	Inner          *node       `json:"inner"`
	Fallback       *node       `json:"fallback"`
	IntegerType    string      `json:"integerType"`
	Scalar         string      `json:"scalar"`
	Text           string      `json:"text"`
	Base           *node       `json:"base"`
	Index          *node       `json:"index"`
	Condition      *node       `json:"condition"`
	Source         *node       `json:"source"`
	EnumName       string      `json:"enumName"`
	Variant        string      `json:"variant"`
	PayloadBinding *string     `json:"payloadBinding"`
	Payload        *node       `json:"payload"`
	TypeArguments  []*node     `json:"typeArguments"`
	Fields         []field     `json:"fields"`
	Variants       []variant   `json:"variants"`
	Parameters     []parameter `json:"parameters"`
	Body           []*node     `json:"body"`
	ElseBody       []*node     `json:"elseBody"`
	Elements       []*node     `json:"elements"`
	Path           []string    `json:"path"`
	Operator       string      `json:"operator"`
	Operation      string      `json:"operation"`
	Member         string      `json:"member"`
	Mutable        bool        `json:"mutable"`
}

var emptyNodeDetail NodeDetail

func (n *node) cold() *NodeDetail {
	if n.NodeDetail == nil {
		return &emptyNodeDetail
	}
	return n.NodeDetail
}

type field struct {
	Name       string `json:"name"`
	Visibility string `json:"visibility"`
	Type       *node  `json:"type"`
	Value      *node  `json:"value"`
}

type variant struct {
	Name    string `json:"name"`
	Payload *node  `json:"payload"`
}

type parameter struct {
	Name    string `json:"name"`
	Mutable bool   `json:"mutable"`
	Type    *node  `json:"type"`
}

type binding struct {
	Name    string `json:"name"`
	Mutable bool   `json:"mutable"`
}

type document struct {
	SchemaVersion int            `json:"schemaVersion"`
	Items         []*node        `json:"items"`
	Modules       []sourceModule `json:"modules,omitempty"`
}

type sourceModule struct {
	Name         string   `json:"name"`
	Dependencies []string `json:"dependencies"`
}

type Options struct {
	ImmutableValueTypes []string `json:"immutableValueTypes"`
	ReadonlyValueTypes  []string `json:"readonlyValueTypes,omitempty"`
	Split               bool     `json:"split,omitempty"`
	SchemaImportPath    string   `json:"schemaImportPath,omitempty"`
	// A split with runtime facts emits only the checks module; the runtime items it is given
	// need only their declarations. EmitFacts records those facts from a whole split.
	RuntimeFacts *RuntimeFacts `json:"runtimeFacts,omitempty"`
	EmitFacts    bool          `json:"emitFacts,omitempty"`
	// A whole split emits the runtime's declarations one by one in place of its files.
	EmitDeclarations bool `json:"emitDeclarations,omitempty"`
	// The package name of the checks; "generated" when empty.
	ChecksPackage string `json:"checksPackage,omitempty"`
}

// What a checks-only split needs from the whole split of a runtime: the module and item
// behind every top-level Go name, and the types the runtime copies inside vectors.
type RuntimeFacts struct {
	Declarers      map[string]string `json:"declarers"`
	VectorElements []string          `json:"vectorElements"`
}

// The AST decodes in the same pass as the options because the full corpus is too large to buffer twice.
type configuredInput struct {
	AST     *document
	Options Options
}

func TranspileConfigured(input []byte) ([]byte, error) {
	configured, err := decodeConfigured(input)
	if err != nil {
		return nil, err
	}
	if configured.AST == nil {
		return nil, fmt.Errorf("missing configured AST")
	}
	return transpileDocument(configured.AST, configured.Options)
}

type contractError string

func reject(message string) {
	panic(contractError(message))
}

//go:embed runtime/prelude.go
var runtimeSource string

type generator struct {
	enums          map[string][]variant
	structs        map[string]*node
	types          map[string]bool
	names          map[string]string
	constants      map[string]*node
	functions      map[string]*node
	publicEnum     map[string]bool
	immutable      map[string]bool
	byteEquality   map[string]bool
	locals         map[string]string
	localTypes     map[string]*node
	vectorElements map[string]bool
}

func collectVectorElements(value *node, elements map[string]bool) {
	if value == nil {
		return
	}
	if value.Kind == "path" && path(value) == "Vec" && len(value.cold().TypeArguments) == 1 {
		elements[path(value.cold().TypeArguments[0])] = true
	}
	for _, child := range []*node{value.Type, value.cold().ReturnType, value.Value, value.Initializer, value.cold().Inner} {
		collectVectorElements(child, elements)
	}
	for _, field := range value.cold().Fields {
		collectVectorElements(field.Type, elements)
	}
	for _, variant := range value.cold().Variants {
		collectVectorElements(variant.Payload, elements)
	}
	for _, parameter := range value.cold().Parameters {
		collectVectorElements(parameter.Type, elements)
	}
	for _, child := range value.cold().Body {
		collectVectorElements(child, elements)
	}
	for _, child := range value.cold().ElseBody {
		collectVectorElements(child, elements)
	}
}

func schemaFunctionName(name string) string {
	const prefix = "sql__pg_catalog__"
	if strings.HasPrefix(name, "sql__") && !strings.HasPrefix(name, prefix) {
		reject("unsupported CHECK operation schema in " + name)
	}
	if !strings.HasPrefix(name, prefix) {
		return name
	}
	return strings.TrimPrefix(name, prefix)
}

// qualifyModuleReferences replaces expression identifiers with selectors while
// leaving declaration names, field names, and local bindings untouched.
func qualifyModuleReferences(value reflect.Value, owned func(*ast.Ident) bool, module string) {
	if !value.IsValid() {
		return
	}
	switch value.Kind() {
	case reflect.Interface:
		if value.IsNil() {
			return
		}
		if value.CanSet() {
			if identifier, ok := value.Interface().(*ast.Ident); ok && owned(identifier) {
				value.Set(reflect.ValueOf(&ast.SelectorExpr{
					X:   &ast.Ident{Name: module, NamePos: identifier.NamePos},
					Sel: identifier,
				}))
				return
			}
		}
		qualifyModuleReferences(value.Elem(), owned, module)
	case reflect.Pointer:
		if !value.IsNil() {
			if _, ok := value.Interface().(*ast.Ident); ok {
				return
			}
			if pair, ok := value.Interface().(*ast.KeyValueExpr); ok {
				qualifyModuleReferences(reflect.ValueOf(pair).Elem().FieldByName("Value"), owned, module)
				return
			}
			qualifyModuleReferences(value.Elem(), owned, module)
		}
	case reflect.Struct:
		for index := 0; index < value.NumField(); index++ {
			field := value.Field(index)
			if field.CanInterface() {
				qualifyModuleReferences(field, owned, module)
			}
		}
	case reflect.Slice:
		for index := 0; index < value.Len(); index++ {
			qualifyModuleReferences(value.Index(index), owned, module)
		}
	}
}

func inspectModuleIdentifiers(node ast.Node, visit func(*ast.Ident)) {
	ast.Inspect(node, func(node ast.Node) bool {
		switch value := node.(type) {
		case *ast.KeyValueExpr:
			inspectModuleIdentifiers(value.Value, visit)
			return false
		case *ast.SelectorExpr:
			inspectModuleIdentifiers(value.X, visit)
			return false
		case *ast.Ident:
			visit(value)
		}
		return true
	})
}

func opaqueStruct(value *node) bool {
	if value == nil || value.Kind != "struct" || value.cold().Visibility != "public" || len(value.cold().Fields) == 0 {
		return false
	}
	for _, field := range value.cold().Fields {
		if field.Visibility != "private" {
			return false
		}
	}
	return true
}

func casedName(name string, exported bool) string {
	parts := strings.Split(name, "_")
	for index, part := range parts {
		if part != "" {
			if strings.ToUpper(part) == part {
				part = strings.ToLower(part)
			}
			first, size := utf8.DecodeRuneInString(part)
			parts[index] = string(unicode.ToUpper(first)) + part[size:]
		}
	}
	result := strings.Join(parts, "")
	if !exported && result != "" {
		first, size := utf8.DecodeRuneInString(result)
		result = string(unicode.ToLower(first)) + result[size:]
	}
	return result
}

func (g *generator) name(name string) string {
	if generated, ok := g.names[name]; ok {
		return generated
	}
	return name
}

func (g *generator) fieldName(owner, name string) string {
	structure := g.structs[owner]
	if structure != nil {
		for _, field := range structure.cold().Fields {
			if field.Name == name {
				return casedName(name, field.Visibility == "public")
			}
		}
	}
	reject("unknown struct field " + owner + "." + name)
	return ""
}

func namedType(name string) *node {
	return &node{Kind: "path", Segments: []string{name}}
}

func (g *generator) inferType(value *node) *node {
	if value == nil {
		return nil
	}
	switch value.Kind {
	case "path":
		if len(value.Segments) == 1 {
			if local := g.localTypes[value.Segments[0]]; local != nil {
				return local
			}
			return g.constants[value.Segments[0]]
		}
		if len(value.Segments) == 2 {
			return namedType(value.Segments[0])
		}
	case "parenthesized":
		return g.inferType(value.cold().Inner)
	case "borrow":
		return &node{Kind: "reference", NodeDetail: &NodeDetail{Inner: g.inferType(value.Value)}}
	case "struct-literal":
		return namedType(strings.Join(value.cold().Path, "::"))
	case "field":
		base := g.inferType(value.cold().Base)
		if base != nil && base.Kind == "reference" {
			base = base.cold().Inner
		}
		if base != nil && base.Kind == "path" {
			structure := g.structs[path(base)]
			if structure != nil {
				for _, field := range structure.cold().Fields {
					if field.Name == value.cold().Member {
						return field.Type
					}
				}
			}
		}
	case "index-from-signed":
		return namedType("usize")
	case "float", "float-from-text":
		return namedType("f64")
	case "float-bits":
		switch value.cold().Operation {
		case "decode-double", "decode-single":
			return namedType("f64")
		case "encode-double":
			return namedType("i64")
		case "encode-single":
			return namedType("i32")
		default:
			reject("unknown float bit conversion")
		}
	case "integer":
		if value.cold().IntegerType == "i64" {
			return namedType("i64")
		}
		return namedType("usize")
	case "unary":
		if value.cold().Operator == "negate" {
			if path(g.inferType(value.Value)) == "f64" {
				return namedType("f64")
			}
			return namedType("i32")
		}
	case "character", "character-from-codepoint":
		return namedType("char")
	case "boolean":
		return namedType("bool")
	case "string":
		return &node{Kind: "reference", NodeDetail: &NodeDetail{Inner: namedType("str")}}
	case "cast":
		return value.cold().TargetType
	case "binary":
		if value.cold().Operator == "add" || value.cold().Operator == "subtract" || value.cold().Operator == "multiply" || value.cold().Operator == "divide" || value.cold().Operator == "remainder" {
			if path(g.inferType(value.Left)) == "i32" || path(g.inferType(value.Right)) == "i32" {
				return namedType("i32")
			}
			return g.inferType(value.Left)
		}
		return namedType("bool")
	case "index":
		base := g.inferType(value.cold().Base)
		if base != nil && base.Kind == "reference" && base.cold().Inner.Kind == "slice" {
			return base.cold().Inner.cold().Inner
		}
		if base != nil && path(base) == "Vec" && len(base.cold().TypeArguments) == 1 {
			return base.cold().TypeArguments[0]
		}
		return nil
	case "method-call":
		switch value.Method {
		case "abs", "sqrt":
			return namedType("f64")
		case "len":
			return namedType("usize")
		case "to_ascii_lowercase":
			return namedType("char")
		case "to_owned":
			return namedType("String")
		case "as_str":
			return &node{Kind: "reference", NodeDetail: &NodeDetail{Inner: namedType("str")}}
		case "clone":
			return g.inferType(value.Receiver)
		case "collect":
			return &node{Kind: "path", Segments: []string{"Vec"}, NodeDetail: &NodeDetail{TypeArguments: []*node{namedType("char")}}}
		}
	case "call":
		if value.Callee != nil && len(value.Callee.Segments) == 1 {
			if function := g.functions[value.Callee.Segments[0]]; function != nil {
				return function.cold().ReturnType
			}
		}
		if value.Callee != nil && len(value.Callee.Segments) == 2 && value.Callee.Segments[0] == "Vec" && value.Callee.Segments[1] == "new" {
			return &node{Kind: "path", Segments: []string{"Vec"}, NodeDetail: &NodeDetail{TypeArguments: []*node{namedType("usize")}}}
		}
		if value.Callee != nil && len(value.Callee.Segments) == 2 {
			return namedType(value.Callee.Segments[0])
		}
	}
	return nil
}

func (g *generator) fieldOwner(value *node) string {
	valueType := g.inferType(value)
	if valueType != nil && valueType.Kind == "reference" {
		valueType = valueType.cold().Inner
	}
	if valueType == nil || valueType.Kind != "path" {
		reject("cannot resolve struct field owner")
	}
	return path(valueType)
}

func cloneTypes(types map[string]*node) map[string]*node {
	copy := make(map[string]*node, len(types))
	for name, value := range types {
		copy[name] = value
	}
	return copy
}

func (g *generator) enumKindField(name string) string {
	if g.publicEnum[name] {
		return "Kind"
	}
	return "kind"
}

func (g *generator) enumPayloadField(name, variant string) string {
	if g.publicEnum[name] {
		return casedName(variant, true)
	}
	return casedName(variant, false)
}

func cloneLocals(locals map[string]string) map[string]string {
	copy := make(map[string]string, len(locals))
	for name, generated := range locals {
		copy[name] = generated
	}
	return copy
}

func path(value *node) string {
	if value == nil {
		reject("missing node")
	}
	if value.Kind != "path" {
		reject("expected path")
	}
	return strings.Join(value.Segments, "::")
}

func Transpile(input []byte) ([]byte, error) {
	return TranspileWithOptions(input, Options{})
}

func TranspileWithOptions(input []byte, options Options) ([]byte, error) {
	decoder := json.NewDecoder(bytes.NewReader(input))
	decoder.DisallowUnknownFields()
	var document document
	if err := decoder.Decode(&document); err != nil {
		return nil, err
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		return nil, fmt.Errorf("trailing JSON: %v", err)
	}
	return transpileDocument(&document, options)
}

func transpileDocument(document *document, options Options) (output []byte, err error) {
	defer func() {
		if value := recover(); value != nil {
			if contract, ok := value.(contractError); ok {
				err = fmt.Errorf("AST contract violation: %s", contract)
				output = nil
			} else {
				panic(value)
			}
		}
	}()
	if document.SchemaVersion != 1 {
		return nil, fmt.Errorf("unsupported AST version %d", document.SchemaVersion)
	}
	generator := generator{
		enums: make(map[string][]variant), structs: make(map[string]*node),
		types: make(map[string]bool), names: make(map[string]string),
		constants:  make(map[string]*node),
		functions:  make(map[string]*node),
		publicEnum: make(map[string]bool),
		immutable:  make(map[string]bool),
	}
	// Vector elements decide which runtime copy helpers exist, so only the runtime modules decide
	// them; a check may not need a copy the runtime omits.
	generator.vectorElements = map[string]bool{}
	checkVectors := map[string]bool{}
	for _, item := range document.Items {
		if item != nil && item.cold().Module == "checks" {
			collectVectorElements(item, checkVectors)
		} else {
			collectVectorElements(item, generator.vectorElements)
		}
	}
	// The runtime items of a checks-only split carry no bodies, so their vectors come from the facts.
	if options.RuntimeFacts != nil {
		for _, name := range options.RuntimeFacts.VectorElements {
			generator.vectorElements[name] = true
		}
	}
	for _, item := range document.Items {
		if item == nil {
			continue
		}
		generatedName := item.cold().Name
		if options.Split && item.cold().Module != "regex_engine" {
			generatedName = schemaFunctionName(generatedName)
		}
		// Exported names follow declared visibility alone, so a runtime package's public surface
		// does not depend on which checks are emitted with it.
		exported := item.cold().Visibility == "public" || item.cold().Visibility == "crate"
		if options.Split && strings.HasPrefix(item.cold().Name, "sql__pg_catalog__") {
			exported = true
		}
		generator.names[item.cold().Name] = casedName(generatedName, exported)
		if item.Kind == "constant" {
			generator.constants[item.cold().Name] = item.Type
		}
		if item.Kind == "function" {
			generator.functions[item.cold().Name] = item
		}
		if item != nil && item.Kind == "enum" {
			generator.enums[item.cold().Name] = item.cold().Variants
			generator.publicEnum[item.cold().Name] = item.cold().Visibility == "public"
		}
		if item != nil && (item.Kind == "enum" || item.Kind == "struct") {
			generator.types[item.cold().Name] = true
		}
		if item.Kind == "struct" {
			generator.structs[item.cold().Name] = item
		}
	}
	generator.collectByteEquality(document.Items)
	for _, name := range options.ReadonlyValueTypes {
		item := generator.structs[name]
		if item == nil {
			for _, candidate := range document.Items {
				if candidate != nil && candidate.Kind == "enum" && candidate.cold().Name == name {
					item = candidate
					break
				}
			}
		}
		if item == nil || !hasDerive(item, "Clone") || opaqueStruct(item) {
			return nil, fmt.Errorf("readonly value type must be a nonopaque Clone type: %s", name)
		}
	}
	for _, name := range options.ImmutableValueTypes {
		generator.immutable[name] = true
	}
	for name := range checkVectors {
		if generator.immutable[name] && !generator.vectorElements[name] {
			return nil, fmt.Errorf("CHECK evaluators copy vectors of %s, which the runtime does not copy", name)
		}
	}
	for name := range generator.immutable {
		item := generator.structs[name]
		if item == nil {
			for _, candidate := range document.Items {
				if candidate != nil && candidate.Kind == "enum" && candidate.cold().Name == name {
					item = candidate
					break
				}
			}
		}
		if item == nil || !hasDerive(item, "Clone") || opaqueStruct(item) {
			return nil, fmt.Errorf("immutable value type must be a nonopaque Clone type: %s", name)
		}
		if item.Kind == "struct" {
			for _, field := range item.cold().Fields {
				if !generator.immutableField(field.Type) {
					return nil, fmt.Errorf("immutable value type has an unsupported field: %s", name)
				}
			}
		} else {
			for _, variant := range item.cold().Variants {
				if variant.Payload != nil && !generator.immutableField(variant.Payload) {
					return nil, fmt.Errorf("immutable value type has an unsupported field: %s", name)
				}
			}
		}
	}
	fset := token.NewFileSet()
	runtime, parseError := parser.ParseFile(fset, "runtime/prelude.go", runtimeSource, 0)
	if parseError != nil {
		return nil, parseError
	}
	file := &ast.File{Name: ast.NewIdent("generated"), Decls: append([]ast.Decl(nil), runtime.Decls...)}
	if !options.Split {
		for _, item := range document.Items {
			file.Decls = append(file.Decls, generator.goItem(item)...)
		}
		var outputBuffer bytes.Buffer
		if formatError := format.Node(&outputBuffer, fset, file); formatError != nil {
			return nil, formatError
		}
		return outputBuffer.Bytes(), nil
	}
	if options.SchemaImportPath == "" {
		return nil, fmt.Errorf("split CHECK output requires schema import path")
	}
	rootPath := strings.TrimSuffix(options.SchemaImportPath, "/pg_catalog")
	moduleOrder := []string{"langruntime", "checkruntime", "regex_engine", "pg_catalog", "checks"}
	packages := map[string]string{
		"langruntime": "langruntime", "checkruntime": "checkruntime",
		"regex_engine": "regexengine", "pg_catalog": "pg_catalog", "checks": "generated",
	}
	if options.ChecksPackage != "" {
		packages["checks"] = options.ChecksPackage
	}
	keys := map[string]string{
		"langruntime": "language", "checkruntime": "runtime", "regex_engine": "regex",
		"pg_catalog": "operations", "checks": "checks",
	}
	files := make(map[string]*ast.File)
	// The maintained source each of a module's declarations was translated from.
	sources := make(map[string][]string)
	owned := make(map[string]map[string]bool)
	for _, module := range moduleOrder {
		files[module] = &ast.File{Name: ast.NewIdent(packages[module])}
		owned[module] = make(map[string]bool)
	}
	// Every module is resolved in one flat scope below, where a second declaration of a Go name
	// would silently lose to the first; any repeated name is an error instead.
	declarers := make(map[string]string)
	declare := func(declarations []ast.Decl, module, item string) error {
		names := make(map[string]bool)
		collectDeclarationNames(declarations, names)
		for name := range names {
			if previous, ok := declarers[name]; ok {
				return fmt.Errorf("Go name %s is declared by both %s and %s", name, previous, module+"::"+item)
			}
			declarers[name] = module + "::" + item
			owned[module][name] = true
		}
		return nil
	}
	// A checks-only split declares the runtime's names as stubs: identifiers resolve by scope
	// alone, so the checks bind to the same runtime declarations as in the whole program.
	var stubs []ast.Decl
	if facts := options.RuntimeFacts; facts != nil {
		names := make([]string, 0, len(facts.Declarers))
		for name := range facts.Declarers {
			names = append(names, name)
		}
		sort.Strings(names)
		for _, name := range names {
			module, _, _ := strings.Cut(facts.Declarers[name], "::")
			if owned[module] == nil || module == "checks" {
				return nil, fmt.Errorf("runtime facts name an unsupported module: %s", facts.Declarers[name])
			}
			declarers[name] = facts.Declarers[name]
			owned[module][name] = true
			stubs = append(stubs, &ast.GenDecl{Tok: token.VAR, Specs: []ast.Spec{&ast.ValueSpec{Names: []*ast.Ident{ast.NewIdent(name)}, Type: ast.NewIdent("int")}}})
		}
	} else {
		files["langruntime"].Decls = runtime.Decls
		sources["langruntime"] = make([]string, len(runtime.Decls))
		if err := declare(runtime.Decls, "langruntime", "prelude"); err != nil {
			return nil, err
		}
	}
	for _, item := range document.Items {
		file := files[item.cold().Module]
		if file == nil || item.cold().Module == "langruntime" {
			return nil, fmt.Errorf("CHECK item has no supported module: %s", item.cold().Name)
		}
		if options.RuntimeFacts != nil && item.cold().Module != "checks" {
			continue
		}
		declarations := generator.goItem(item)
		file.Decls = append(file.Decls, declarations...)
		for range declarations {
			sources[item.cold().Module] = append(sources[item.cold().Module], item.cold().SourceFile)
		}
		if err := declare(declarations, item.cold().Module, item.cold().Name); err != nil {
			return nil, err
		}
	}
	ownerOf := make(map[string]string)
	for module, names := range owned {
		for name := range names {
			ownerOf[name] = module
		}
	}
	// The top-level name each identifier of the declarations resolves to, read from a parse of the
	// whole program; for checks alone, by scope from the checks themselves, which resolves alike.
	var resolved func(*ast.Ident) (string, bool)
	var places []*ast.Expr
	if options.RuntimeFacts != nil {
		var resolution map[*ast.Ident]string
		resolution, places = resolveChecks(files["checks"].Decls, ownerOf)
		resolved = func(identifier *ast.Ident) (string, bool) {
			name, ok := resolution[identifier]
			return name, ok
		}
	} else {
		var flat bytes.Buffer
		declarations := append([]ast.Decl(nil), stubs...)
		for _, module := range moduleOrder {
			declarations = append(declarations, files[module].Decls...)
		}
		if err := format.Node(&flat, fset, &ast.File{Name: goIdent("generated"), Decls: declarations}); err != nil {
			return nil, err
		}
		bound, err := parser.ParseFile(fset, "bindings.go", flat.Bytes(), 0)
		if err != nil {
			return nil, err
		}
		offset := len(stubs)
		for _, module := range moduleOrder {
			length := len(files[module].Decls)
			files[module].Decls = bound.Decls[offset : offset+length]
			offset += length
		}
		resolved = func(identifier *ast.Ident) (string, bool) {
			if identifier.Obj == nil || bound.Scope.Objects[identifier.Name] != identifier.Obj || ownerOf[identifier.Name] == "" {
				return "", false
			}
			return identifier.Name, true
		}
	}
	dependencies := make(map[string]map[string]bool)
	exports := make(map[string]bool)
	// What each declaration names, read before qualification rewrites the trees.
	named := make(map[ast.Decl]map[string]bool)
	external := make(map[string]bool)
	for _, module := range moduleOrder {
		dependencies[module] = make(map[string]bool)
		for _, declaration := range files[module].Decls {
			named[declaration] = make(map[string]bool)
			inspectModuleIdentifiers(declaration, func(identifier *ast.Ident) {
				name, ok := resolved(identifier)
				if !ok {
					return
				}
				owner := ownerOf[name]
				named[declaration][name] = true
				if owner != module {
					dependencies[module][owner] = true
					exports[name] = true
					external[name] = true
				}
			})
		}
	}
	// A cross-package reference needs an exported declaration; renaming it on use would make the
	// package surface depend on its users and could land on another declaration's name.
	for name := range exports {
		if !token.IsExported(name) {
			return nil, fmt.Errorf("%s is referenced from another package but declared unexported in %s", name, ownerOf[name])
		}
	}
	result := make(map[string]any)
	var emitted []Declaration
	for _, module := range moduleOrder {
		file := files[module]
		if options.RuntimeFacts != nil && module != "checks" {
			continue
		}
		if len(file.Decls) == 0 {
			result[keys[module]] = ""
			continue
		}
		var imports []ast.Spec
		for _, owner := range moduleOrder {
			if !dependencies[module][owner] {
				continue
			}
			owner := owner
			qualified := func(identifier *ast.Ident) bool {
				name, ok := resolved(identifier)
				return ok && ownerOf[name] == owner
			}
			if options.RuntimeFacts != nil {
				// The checks alone: the places their resolution found.
				for _, place := range places {
					if identifier, ok := (*place).(*ast.Ident); ok && qualified(identifier) {
						*place = &ast.SelectorExpr{X: ast.NewIdent(packages[owner]), Sel: identifier}
					}
				}
			} else {
				for _, declaration := range file.Decls {
					qualifyModuleReferences(reflect.ValueOf(declaration), qualified, packages[owner])
				}
			}
			path := rootPath + "/" + packages[owner]
			if owner == "checks" {
				path = rootPath
			}
			imports = append(imports, &ast.ImportSpec{
				Name: ast.NewIdent(packages[owner]),
				Path: &ast.BasicLit{Kind: token.STRING, Value: fmt.Sprintf("%q", path)},
			})
		}
		if options.EmitDeclarations && module != "checks" {
			declarations, err := moduleDeclarations(fset, file, packages[module], sources[module], named)
			if err != nil {
				return nil, err
			}
			emitted = append(emitted, declarations...)
			continue
		}
		sort.Slice(imports, func(left, right int) bool {
			return imports[left].(*ast.ImportSpec).Path.Value < imports[right].(*ast.ImportSpec).Path.Value
		})
		if len(imports) > 0 {
			file.Decls = append([]ast.Decl{&ast.GenDecl{Tok: token.IMPORT, Specs: imports}}, file.Decls...)
		}
		var output bytes.Buffer
		if err := format.Node(&output, fset, file); err != nil {
			return nil, err
		}
		result[keys[module]] = output.String()
	}
	if options.EmitDeclarations {
		result["declarations"] = emitted
	}
	if options.RuntimeFacts != nil {
		result["references"] = sortedNames(external)
	}
	if options.EmitFacts {
		facts := RuntimeFacts{Declarers: make(map[string]string)}
		for name, declarer := range declarers {
			if !strings.HasPrefix(declarer, "checks::") {
				facts.Declarers[name] = declarer
			}
		}
		for name := range generator.vectorElements {
			facts.VectorElements = append(facts.VectorElements, name)
		}
		sort.Strings(facts.VectorElements)
		encoded, err := json.Marshal(facts)
		if err != nil {
			return nil, err
		}
		// The parts are strings, so the facts travel as encoded JSON alongside them.
		result["facts"] = string(encoded)
	}
	return json.Marshal(result)
}

func collectDeclarationNames(declarations []ast.Decl, names map[string]bool) {
	for _, declaration := range declarations {
		switch declaration := declaration.(type) {
		case *ast.FuncDecl:
			names[declaration.Name.Name] = true
		case *ast.GenDecl:
			for _, specification := range declaration.Specs {
				switch specification := specification.(type) {
				case *ast.TypeSpec:
					names[specification.Name.Name] = true
				case *ast.ValueSpec:
					for _, name := range specification.Names {
						names[name.Name] = true
					}
				}
			}
		}
	}
}

func hasDerive(item *node, name string) bool {
	for _, derive := range item.cold().Derives {
		if derive == name {
			return true
		}
	}
	return false
}

func (g *generator) immutableField(value *node) bool {
	if value == nil {
		return false
	}
	if value.Kind == "reference" {
		return path(value.cold().Inner) == "str"
	}
	if isBytes(value) {
		return true
	}
	switch path(value) {
	case "usize", "u32", "i32", "i64", "f64", "bool", "char", "String":
		return true
	default:
		return g.immutable[path(value)]
	}
}

// Whether a type is bytes, owned or borrowed: both are a slice nothing writes in place.
func isBytes(value *node) bool {
	if value == nil {
		return false
	}
	if value.Kind == "reference" {
		inner := value.cold().Inner
		if inner != nil && inner.Kind == "slice" {
			element := inner.cold().Inner
			return element != nil && element.Kind == "path" && path(element) == "u8"
		}
		return isBytes(inner)
	}
	return value.Kind == "path" && path(value) == "Vec" && len(value.cold().TypeArguments) == 1 && value.cold().TypeArguments[0].Kind == "path" && path(value.cold().TypeArguments[0]) == "u8"
}

// The records Go cannot compare with ==, since they hold bytes: each derives equality and
// reaches bytes through its fields or payloads, and is compared by a helper its declaration
// carries.
func (g *generator) collectByteEquality(items []*node) {
	g.byteEquality = map[string]bool{}
	for changed := true; changed; {
		changed = false
		for _, item := range items {
			if item == nil || (item.Kind != "enum" && item.Kind != "struct") || !hasDerive(item, "PartialEq") || g.byteEquality[item.cold().Name] {
				continue
			}
			reaches := func(value *node) bool {
				return value != nil && (isBytes(value) || (value.Kind == "path" && g.byteEquality[path(value)]))
			}
			found := false
			for _, field := range item.cold().Fields {
				found = found || reaches(field.Type)
			}
			for _, variant := range item.cold().Variants {
				found = found || reaches(variant.Payload)
			}
			if found {
				g.byteEquality[item.cold().Name] = true
				changed = true
			}
		}
	}
}
