package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/format"
	"go/parser"
	"go/scanner"
	"go/token"
	"strconv"
	"strings"
	"unsafe"
)

type wireFile struct {
	Package string `json:"package"`
	// The comments before the package clause, each whole, in order.
	Comments     []string     `json:"comments,omitempty"`
	Source       string       `json:"source,omitempty"`
	Imports      []wireImport `json:"imports"`
	Declarations []wireNode   `json:"declarations"`
}

type wireImport struct {
	Alias string `json:"alias,omitempty"`
	Path  string `json:"path"`
}

type wireField struct {
	Names []string `json:"names,omitempty"`
	Type  wireNode `json:"type"`
	Tag   string   `json:"tag,omitempty"`
}

type wireNode struct {
	Kind        string      `json:"kind"`
	Name        string      `json:"name,omitempty"`
	Doc         string      `json:"doc,omitempty"`
	Value       string      `json:"value,omitempty"`
	Type        *wireNode   `json:"type,omitempty"`
	Left        *wireNode   `json:"left,omitempty"`
	Right       *wireNode   `json:"right,omitempty"`
	Expression  *wireNode   `json:"expression,omitempty"`
	Fields      []wireField `json:"fields,omitempty"`
	Parameters  []wireField `json:"parameters,omitempty"`
	Results     []wireField `json:"results,omitempty"`
	Receiver    []wireField `json:"receiver,omitempty"`
	TypeParams  []wireField `json:"typeParams,omitempty"`
	Body        []wireNode  `json:"body,omitempty"`
	Arguments   []wireNode  `json:"arguments,omitempty"`
	Elements    []wireNode  `json:"elements,omitempty"`
	Targets     []wireNode  `json:"targets,omitempty"`
	Expressions []wireNode  `json:"expressions,omitempty"`
	Operator    string      `json:"operator,omitempty"`
	Condition   *wireNode   `json:"condition,omitempty"`
	Init        *wireNode   `json:"init,omitempty"`
}

var input, output []byte

//go:wasmexport alloc
func alloc(size uint32) uint32 {
	if size == 0 {
		input = nil
		return 0
	}
	input = make([]byte, size)
	return uint32(uintptr(unsafe.Pointer(&input[0])))
}

//go:wasmexport render
func render() uint32 {
	var err error
	output, err = renderFile(input)
	if err != nil {
		output = []byte(err.Error())
		return 1
	}
	return 0
}

//go:wasmexport output_ptr
func outputPtr() uint32 {
	if len(output) == 0 {
		return 0
	}
	return uint32(uintptr(unsafe.Pointer(&output[0])))
}

//go:wasmexport output_len
func outputLen() uint32 {
	return uint32(len(output))
}

//go:wasmexport dispose
func dispose() {
	input = nil
	output = nil
}

func main() {}

func renderFile(input []byte) ([]byte, error) {
	var source wireFile
	if err := json.Unmarshal(input, &source); err != nil {
		return nil, fmt.Errorf("decode AST: %w", err)
	}
	if !token.IsIdentifier(source.Package) {
		return nil, fmt.Errorf("invalid package identifier %q", source.Package)
	}

	file := &ast.File{Name: ast.NewIdent(source.Package)}
	var runtimeDecls []ast.Decl
	if source.Source != "" {
		parsed, err := parser.ParseFile(token.NewFileSet(), "runtime.go", source.Source, 0)
		if err != nil {
			return nil, fmt.Errorf("parse runtime: %w", err)
		}
		if parsed.Name.Name != source.Package {
			return nil, fmt.Errorf("runtime package does not match %q", source.Package)
		}
		// A type declaration keeps the directives of its doc comment, such as a linter's; the
		// runtime's other comments are left out.
		commented, err := parser.ParseFile(token.NewFileSet(), "runtime.go", source.Source, parser.ParseComments)
		if err != nil {
			return nil, fmt.Errorf("parse runtime comments: %w", err)
		}
		for index, decl := range parsed.Decls {
			if gen, ok := decl.(*ast.GenDecl); ok && gen.Tok == token.TYPE {
				if gen.Doc = directives(commented.Decls[index].(*ast.GenDecl).Doc); gen.Doc != nil {
					// The positions are the parse's, which the printer does not know; it writes the
					// comment before a declaration only where the declaration has none.
					gen.TokPos = token.NoPos
				}
			}
		}
		for _, decl := range parsed.Decls {
			if gen, ok := decl.(*ast.GenDecl); ok && gen.Tok == token.IMPORT {
				for _, spec := range gen.Specs {
					imp := spec.(*ast.ImportSpec)
					path, err := strconv.Unquote(imp.Path.Value)
					if err != nil {
						return nil, err
					}
					alias := ""
					if imp.Name != nil {
						alias = imp.Name.Name
					}
					source.Imports = append(source.Imports, wireImport{Path: path, Alias: alias})
				}
			} else {
				runtimeDecls = append(runtimeDecls, decl)
			}
		}
	}
	if len(source.Imports) > 0 {
		specs := make([]ast.Spec, 0, len(source.Imports))
		seenImports := make(map[string]string)
		for _, item := range source.Imports {
			if alias, ok := seenImports[item.Path]; ok {
				if alias != item.Alias {
					return nil, fmt.Errorf("conflicting aliases for import %q", item.Path)
				}
				continue
			}
			seenImports[item.Path] = item.Alias
			spec := &ast.ImportSpec{Path: &ast.BasicLit{Kind: token.STRING, Value: strconv.Quote(item.Path)}}
			if item.Alias != "" {
				if !token.IsIdentifier(item.Alias) {
					return nil, fmt.Errorf("invalid import alias %q", item.Alias)
				}
				spec.Name = ast.NewIdent(item.Alias)
			}
			specs = append(specs, spec)
		}
		file.Decls = append(file.Decls, &ast.GenDecl{Tok: token.IMPORT, Specs: specs})
	}
	file.Decls = append(file.Decls, runtimeDecls...)
	for index := range source.Declarations {
		declaration, err := declaration(&source.Declarations[index])
		if err != nil {
			return nil, fmt.Errorf("declaration %d: %w", index, err)
		}
		file.Decls = append(file.Decls, declaration)
	}

	fset, err := leadingComments(file, source.Comments)
	if err != nil {
		return nil, err
	}
	var result bytes.Buffer
	if err := format.Node(&result, fset, file); err != nil {
		return nil, fmt.Errorf("format AST: %w", err)
	}
	// The nodes have no positions, so the printer neither sorts the imports nor spaces the
	// declarations as gofmt does from source; formatting the printed source once more does both.
	formatted, err := format.Source(result.Bytes())
	if err != nil {
		return nil, fmt.Errorf("format source: %w", err)
	}
	return formatted, nil
}

// Places the comments before the package clause, each text apart from the next and from the clause
// by a blank line, so that none is the package's doc comment. A text is one or more comments,
// laid out as written. The printer separates comments by their lines, so they and the clause get
// positions in a file of their own; it lies past every position a parsed runtime declaration
// keeps, which stay without a line as the generated nodes are.
func leadingComments(file *ast.File, texts []string) (*token.FileSet, error) {
	fset := token.NewFileSet()
	if len(texts) == 0 {
		return fset, nil
	}
	type placed struct {
		offset int
		text   string
	}
	var layout strings.Builder
	var comments []placed
	for index, text := range texts {
		text = strings.TrimSpace(text)
		start := layout.Len()
		found := 0
		var problem error
		var scan scanner.Scanner
		scanned := token.NewFileSet().AddFile("", -1, len(text))
		scan.Init(scanned, []byte(text), func(_ token.Position, message string) {
			problem = fmt.Errorf("leading comment %d: %s", index, message)
		}, scanner.ScanComments)
		for {
			pos, tok, literal := scan.Scan()
			if tok == token.EOF {
				break
			}
			if tok != token.COMMENT {
				return nil, fmt.Errorf("leading comment %d is not a comment", index)
			}
			comments = append(comments, placed{start + scanned.Offset(pos), literal})
			found++
		}
		if problem != nil {
			return nil, problem
		}
		if found == 0 {
			return nil, fmt.Errorf("leading comment %d is empty", index)
		}
		layout.WriteString(text)
		layout.WriteString("\n\n")
	}
	clause := layout.Len()
	layout.WriteString("package")
	const base = 1 << 30
	lines := fset.AddFile("leading.go", base, layout.Len())
	lines.SetLinesForContent([]byte(layout.String()))
	// One group, held as the file's doc so that the printer still writes the declarations' own docs
	// from their nodes; the blank line before the clause keeps it from being the package's doc.
	group := &ast.CommentGroup{}
	for _, comment := range comments {
		group.List = append(group.List, &ast.Comment{Slash: lines.Pos(comment.offset), Text: comment.text})
	}
	file.Doc = group
	file.Package = lines.Pos(clause)
	return fset, nil
}

// The directives of a doc comment, without its prose.
func directives(doc *ast.CommentGroup) *ast.CommentGroup {
	if doc == nil {
		return nil
	}
	var kept []*ast.Comment
	for _, comment := range doc.List {
		if strings.HasPrefix(comment.Text, "//") && isDirective(comment.Text[2:]) {
			kept = append(kept, &ast.Comment{Text: comment.Text})
		}
	}
	if len(kept) == 0 {
		return nil
	}
	return &ast.CommentGroup{List: kept}
}

// Whether a line comment, without its //, is a directive, as the go/ast package decides it.
func isDirective(c string) bool {
	if strings.HasPrefix(c, "line ") || strings.HasPrefix(c, "extern ") || strings.HasPrefix(c, "export ") {
		return true
	}
	colon := strings.Index(c, ":")
	if colon <= 0 || colon+1 >= len(c) {
		return false
	}
	for i := 0; i <= colon+1; i++ {
		if i == colon {
			continue
		}
		b := c[i]
		if !('a' <= b && b <= 'z' || '0' <= b && b <= '9') {
			return false
		}
	}
	return true
}

func declaration(node *wireNode) (ast.Decl, error) {
	if !token.IsIdentifier(node.Name) {
		return nil, fmt.Errorf("invalid declaration identifier %q", node.Name)
	}
	switch node.Kind {
	case "function":
		parameters, err := fieldList(node.Parameters)
		if err != nil {
			return nil, err
		}
		results, err := fieldList(node.Results)
		if err != nil {
			return nil, err
		}
		body, err := block(node.Body)
		if err != nil {
			return nil, err
		}
		result := &ast.FuncDecl{Name: ast.NewIdent(node.Name), Type: &ast.FuncType{Params: parameters, Results: results}, Body: body}
		if result.Type.TypeParams, err = typeParams(node.TypeParams); err != nil {
			return nil, err
		}
		if len(node.Receiver) > 0 {
			result.Recv, err = fieldList(node.Receiver)
			if err != nil {
				return nil, err
			}
		}
		result.Doc = comment(node.Doc)
		return result, nil
	case "const", "var":
		value, err := expression(node.Expression)
		if err != nil {
			return nil, err
		}
		spec := &ast.ValueSpec{Names: []*ast.Ident{ast.NewIdent(node.Name)}, Values: []ast.Expr{value}}
		if node.Type != nil {
			spec.Type, err = expression(node.Type)
			if err != nil {
				return nil, err
			}
		}
		kind := token.CONST
		if node.Kind == "var" {
			kind = token.VAR
		}
		return &ast.GenDecl{Tok: kind, Specs: []ast.Spec{spec}}, nil
	case "type":
		value, err := expression(node.Type)
		if err != nil {
			return nil, err
		}
		params, err := typeParams(node.TypeParams)
		if err != nil {
			return nil, err
		}
		return &ast.GenDecl{Doc: comment(node.Doc), Tok: token.TYPE, Specs: []ast.Spec{&ast.TypeSpec{Name: ast.NewIdent(node.Name), TypeParams: params, Type: value}}}, nil
	case "alias":
		value, err := expression(node.Type)
		if err != nil {
			return nil, err
		}
		params, err := typeParams(node.TypeParams)
		if err != nil {
			return nil, err
		}
		// The printer writes the alias's = only where the spec has a position for it.
		return &ast.GenDecl{Doc: comment(node.Doc), Tok: token.TYPE, Specs: []ast.Spec{&ast.TypeSpec{Name: ast.NewIdent(node.Name), TypeParams: params, Assign: 1, Type: value}}}, nil
	default:
		return nil, fmt.Errorf("unsupported declaration kind %q", node.Kind)
	}
}

// comment is a declaration's doc comment, none where it has no text.
func comment(text string) *ast.CommentGroup {
	if text == "" {
		return nil
	}
	group := &ast.CommentGroup{}
	for _, line := range strings.Split(text, "\n") {
		group.List = append(group.List, &ast.Comment{Text: "// " + line})
	}
	return group
}

func expression(node *wireNode) (ast.Expr, error) {
	if node == nil {
		return nil, fmt.Errorf("missing expression")
	}
	switch node.Kind {
	case "ident":
		if !token.IsIdentifier(node.Name) {
			return nil, fmt.Errorf("invalid identifier %q", node.Name)
		}
		return ast.NewIdent(node.Name), nil
	case "parsed":
		value, err := parser.ParseExpr(node.Value)
		if err != nil {
			return nil, fmt.Errorf("parse expression %q: %w", node.Value, err)
		}
		return value, nil
	case "string":
		return &ast.BasicLit{Kind: token.STRING, Value: strconv.Quote(node.Value)}, nil
	case "selector":
		left, err := expression(node.Left)
		if err != nil {
			return nil, err
		}
		if !token.IsIdentifier(node.Name) {
			return nil, fmt.Errorf("invalid selector %q", node.Name)
		}
		return &ast.SelectorExpr{X: left, Sel: ast.NewIdent(node.Name)}, nil
	case "index":
		left, err := expression(node.Left)
		if err != nil {
			return nil, err
		}
		right, err := expression(node.Right)
		if err != nil {
			return nil, err
		}
		return &ast.IndexExpr{X: left, Index: right}, nil
	case "index-list":
		left, err := expression(node.Left)
		if err != nil {
			return nil, err
		}
		indices, err := expressionList(node.Elements)
		if err != nil {
			return nil, err
		}
		return &ast.IndexListExpr{X: left, Indices: indices}, nil
	case "pointer":
		value, err := expression(node.Type)
		if err != nil {
			return nil, err
		}
		return &ast.StarExpr{X: value}, nil
	case "slice":
		value, err := expression(node.Type)
		if err != nil {
			return nil, err
		}
		return &ast.ArrayType{Elt: value}, nil
	case "map":
		key, err := expression(node.Left)
		if err != nil {
			return nil, err
		}
		value, err := expression(node.Right)
		if err != nil {
			return nil, err
		}
		return &ast.MapType{Key: key, Value: value}, nil
	case "struct":
		fields, err := fieldList(node.Fields)
		if err != nil {
			return nil, err
		}
		return &ast.StructType{Fields: fields}, nil
	case "interface":
		fields, err := fieldList(node.Fields)
		if err != nil {
			return nil, err
		}
		return &ast.InterfaceType{Methods: fields}, nil
	case "function-type":
		parameters, err := fieldList(node.Parameters)
		if err != nil {
			return nil, err
		}
		results, err := fieldList(node.Results)
		if err != nil {
			return nil, err
		}
		return &ast.FuncType{Params: parameters, Results: results}, nil
	case "function-literal":
		parameters, err := fieldList(node.Parameters)
		if err != nil {
			return nil, err
		}
		results, err := fieldList(node.Results)
		if err != nil {
			return nil, err
		}
		body, err := block(node.Body)
		if err != nil {
			return nil, err
		}
		return &ast.FuncLit{Type: &ast.FuncType{Params: parameters, Results: results}, Body: body}, nil
	case "ellipsis":
		value, err := expression(node.Type)
		if err != nil {
			return nil, err
		}
		return &ast.Ellipsis{Elt: value}, nil
	case "number":
		if _, err := strconv.ParseInt(node.Value, 10, 64); err != nil {
			return nil, fmt.Errorf("invalid integer %q", node.Value)
		}
		return &ast.BasicLit{Kind: token.INT, Value: node.Value}, nil
	case "call":
		function, err := expression(node.Expression)
		if err != nil {
			return nil, err
		}
		arguments, err := expressionList(node.Arguments)
		if err != nil {
			return nil, err
		}
		return &ast.CallExpr{Fun: function, Args: arguments}, nil
	case "unary":
		value, err := expression(node.Expression)
		if err != nil {
			return nil, err
		}
		switch node.Operator {
		case "*":
			return &ast.StarExpr{X: value}, nil
		case "&":
			return &ast.UnaryExpr{Op: token.AND, X: value}, nil
		case "!":
			return &ast.UnaryExpr{Op: token.NOT, X: value}, nil
		}
		return nil, fmt.Errorf("unsupported unary operator %q", node.Operator)
	case "binary", "key-value":
		left, err := expression(node.Left)
		if err != nil {
			return nil, err
		}
		right, err := expression(node.Right)
		if err != nil {
			return nil, err
		}
		if node.Kind == "key-value" {
			return &ast.KeyValueExpr{Key: left, Value: right}, nil
		}
		operators := map[string]token.Token{"!=": token.NEQ, "==": token.EQL, "&&": token.LAND, "||": token.LOR}
		operator, ok := operators[node.Operator]
		if !ok {
			return nil, fmt.Errorf("unsupported binary operator %q", node.Operator)
		}
		return &ast.BinaryExpr{X: left, Op: operator, Y: right}, nil
	case "composite":
		value, err := expression(node.Type)
		if err != nil {
			return nil, err
		}
		elements, err := expressionList(node.Elements)
		if err != nil {
			return nil, err
		}
		return &ast.CompositeLit{Type: value, Elts: elements}, nil
	default:
		return nil, fmt.Errorf("unsupported expression kind %q", node.Kind)
	}
}

// No type parameters leave the list absent, which the printer would otherwise write as [].
func typeParams(fields []wireField) (*ast.FieldList, error) {
	if len(fields) == 0 {
		return nil, nil
	}
	return fieldList(fields)
}

func fieldList(fields []wireField) (*ast.FieldList, error) {
	result := &ast.FieldList{}
	for index := range fields {
		field := &fields[index]
		value, err := expression(&field.Type)
		if err != nil {
			return nil, fmt.Errorf("field %d: %w", index, err)
		}
		item := &ast.Field{Type: value}
		for _, name := range field.Names {
			if !token.IsIdentifier(name) {
				return nil, fmt.Errorf("invalid field identifier %q", name)
			}
			item.Names = append(item.Names, ast.NewIdent(name))
		}
		if field.Tag != "" {
			item.Tag = &ast.BasicLit{Kind: token.STRING, Value: "`" + field.Tag + "`"}
		}
		result.List = append(result.List, item)
	}
	return result, nil
}

func expressionList(nodes []wireNode) ([]ast.Expr, error) {
	result := make([]ast.Expr, 0, len(nodes))
	for index := range nodes {
		value, err := expression(&nodes[index])
		if err != nil {
			return nil, err
		}
		result = append(result, value)
	}
	return result, nil
}

func block(nodes []wireNode) (*ast.BlockStmt, error) {
	result := &ast.BlockStmt{}
	for index := range nodes {
		value, err := statement(&nodes[index])
		if err != nil {
			return nil, fmt.Errorf("statement %d: %w", index, err)
		}
		result.List = append(result.List, value)
	}
	return result, nil
}

func statement(node *wireNode) (ast.Stmt, error) {
	switch node.Kind {
	case "assign":
		targets, err := expressionList(node.Targets)
		if err != nil {
			return nil, err
		}
		values, err := expressionList(node.Expressions)
		if err != nil {
			return nil, err
		}
		operator := token.ASSIGN
		if node.Operator == ":=" {
			operator = token.DEFINE
		} else if node.Operator != "=" {
			return nil, fmt.Errorf("unsupported assignment operator %q", node.Operator)
		}
		return &ast.AssignStmt{Lhs: targets, Tok: operator, Rhs: values}, nil
	case "local-type":
		copy := *node
		copy.Kind = "type"
		decl, err := declaration(&copy)
		if err != nil {
			return nil, err
		}
		return &ast.DeclStmt{Decl: decl}, nil
	case "var":
		if !token.IsIdentifier(node.Name) {
			return nil, fmt.Errorf("invalid variable identifier %q", node.Name)
		}
		value, err := expression(node.Type)
		if err != nil {
			return nil, err
		}
		return &ast.DeclStmt{Decl: &ast.GenDecl{Tok: token.VAR, Specs: []ast.Spec{&ast.ValueSpec{Names: []*ast.Ident{ast.NewIdent(node.Name)}, Type: value}}}}, nil
	case "return":
		values, err := expressionList(node.Expressions)
		if err != nil {
			return nil, err
		}
		return &ast.ReturnStmt{Results: values}, nil
	case "expression-statement", "defer":
		value, err := expression(node.Expression)
		if err != nil {
			return nil, err
		}
		if node.Kind == "expression-statement" {
			return &ast.ExprStmt{X: value}, nil
		}
		call, ok := value.(*ast.CallExpr)
		if !ok {
			return nil, fmt.Errorf("defer requires a call")
		}
		return &ast.DeferStmt{Call: call}, nil
	case "if", "for":
		condition, err := expression(node.Condition)
		if err != nil {
			return nil, err
		}
		body, err := block(node.Body)
		if err != nil {
			return nil, err
		}
		if node.Kind == "for" {
			return &ast.ForStmt{Cond: condition, Body: body}, nil
		}
		result := &ast.IfStmt{Cond: condition, Body: body}
		if node.Init != nil {
			result.Init, err = statement(node.Init)
			if err != nil {
				return nil, err
			}
		}
		return result, nil
	default:
		return nil, fmt.Errorf("unsupported statement kind %q", node.Kind)
	}
}
