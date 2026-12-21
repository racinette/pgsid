// Command binding-surface lists the exported functions and methods of a Go package that take the
// package's settings type first, as JSON on standard output: each with its name, a method's as
// Type.Method, the value a method is called on, its type parameters, its other parameters and its
// results. A type the package declares is written with the package's name, since the reader is
// outside it.
package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"go/ast"
	"go/parser"
	"go/printer"
	"go/token"
	"os"
	"sort"
	"strings"
)

type parameter struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

type member struct {
	Runtime        string      `json:"runtime"`
	TypeParameters []parameter `json:"typeParameters"`
	Receiver       *parameter  `json:"receiver,omitempty"`
	Parameters     []parameter `json:"parameters"`
	Results        []string    `json:"results"`
}

func main() {
	directory := flag.String("dir", "", "the package's directory")
	settings := flag.String("settings", "Settings", "the settings type's name")
	flag.Parse()
	members, err := surface(*directory, *settings)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	if err := json.NewEncoder(os.Stdout).Encode(map[string]any{"members": members}); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func surface(directory, settings string) ([]member, error) {
	entries, err := os.ReadDir(directory)
	if err != nil {
		return nil, err
	}
	set := token.NewFileSet()
	var files []*ast.File
	name := ""
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".go") || strings.HasSuffix(entry.Name(), "_test.go") {
			continue
		}
		file, err := parser.ParseFile(set, directory+"/"+entry.Name(), nil, parser.SkipObjectResolution)
		if err != nil {
			return nil, err
		}
		if name != "" && file.Name.Name != name {
			return nil, fmt.Errorf("%s holds the packages %s and %s", directory, name, file.Name.Name)
		}
		name = file.Name.Name
		files = append(files, file)
	}
	// The package's own types, which a reader outside it names through the package.
	declared := map[string]bool{}
	for _, file := range files {
		for _, declaration := range file.Decls {
			if general, ok := declaration.(*ast.GenDecl); ok && general.Tok == token.TYPE {
				for _, spec := range general.Specs {
					declared[spec.(*ast.TypeSpec).Name.Name] = true
				}
			}
		}
	}
	members := []member{}
	for _, file := range files {
		for _, declaration := range file.Decls {
			function, ok := declaration.(*ast.FuncDecl)
			if !ok || !function.Name.IsExported() {
				continue
			}
			fields := flat(function.Type.Params)
			if len(fields) == 0 || !isNamed(fields[0].Type, settings) {
				continue
			}
			scope := scope{set: set, name: name, declared: declared, generic: map[string]bool{}}
			item := member{Runtime: function.Name.Name, TypeParameters: []parameter{}, Parameters: []parameter{}, Results: []string{}}
			if function.Recv != nil {
				receiver := flat(function.Recv)[0]
				base := receiver.Type
				if star, ok := base.(*ast.StarExpr); ok {
					base = star.X
				}
				owner, ok := base.(*ast.Ident)
				if !ok {
					return nil, fmt.Errorf("%s: a method taking the settings is of no generic type", function.Name.Name)
				}
				if !owner.IsExported() {
					continue
				}
				if receiver.Name == "" || receiver.Name == "_" {
					return nil, fmt.Errorf("%s.%s: its receiver has no name", owner.Name, function.Name.Name)
				}
				item.Runtime = owner.Name + "." + function.Name.Name
				item.Receiver = &parameter{Name: receiver.Name, Type: scope.text(receiver.Type)}
			}
			for _, field := range flat(function.Type.TypeParams) {
				scope.generic[field.Name] = true
			}
			for _, field := range flat(function.Type.TypeParams) {
				item.TypeParameters = append(item.TypeParameters, parameter{Name: field.Name, Type: scope.text(field.Type)})
			}
			for _, field := range fields[1:] {
				if field.Name == "" || field.Name == "_" {
					return nil, fmt.Errorf("%s: a parameter after the settings has no name", item.Runtime)
				}
				item.Parameters = append(item.Parameters, parameter{Name: field.Name, Type: scope.text(field.Type)})
			}
			for _, field := range flat(function.Type.Results) {
				item.Results = append(item.Results, scope.text(field.Type))
			}
			members = append(members, item)
		}
	}
	sort.Slice(members, func(left, right int) bool { return members[left].Runtime < members[right].Runtime })
	return members, nil
}

type field struct {
	Name string
	Type ast.Expr
}

// Each name of a field list with its type, and a field without a name once.
func flat(list *ast.FieldList) []field {
	var fields []field
	if list == nil {
		return fields
	}
	for _, item := range list.List {
		if len(item.Names) == 0 {
			fields = append(fields, field{Type: item.Type})
		}
		for _, name := range item.Names {
			fields = append(fields, field{Name: name.Name, Type: item.Type})
		}
	}
	return fields
}

func isNamed(expression ast.Expr, name string) bool {
	identifier, ok := expression.(*ast.Ident)
	return ok && identifier.Name == name
}

type scope struct {
	set      *token.FileSet
	name     string
	declared map[string]bool
	generic  map[string]bool
}

// A type's source, with each of the package's own types named through the package.
func (s scope) text(expression ast.Expr) string {
	var out bytes.Buffer
	if err := printer.Fprint(&out, s.set, s.qualified(expression)); err != nil {
		panic(err)
	}
	return out.String()
}

func (s scope) qualified(expression ast.Expr) ast.Expr {
	switch node := expression.(type) {
	case *ast.Ident:
		if s.declared[node.Name] && !s.generic[node.Name] {
			return &ast.SelectorExpr{X: ast.NewIdent(s.name), Sel: ast.NewIdent(node.Name)}
		}
		return node
	case *ast.StarExpr:
		return &ast.StarExpr{X: s.qualified(node.X)}
	case *ast.ArrayType:
		return &ast.ArrayType{Len: node.Len, Elt: s.qualified(node.Elt)}
	case *ast.Ellipsis:
		return &ast.Ellipsis{Elt: s.qualified(node.Elt)}
	case *ast.MapType:
		return &ast.MapType{Key: s.qualified(node.Key), Value: s.qualified(node.Value)}
	case *ast.IndexExpr:
		return &ast.IndexExpr{X: s.qualified(node.X), Index: s.qualified(node.Index)}
	case *ast.IndexListExpr:
		indices := make([]ast.Expr, len(node.Indices))
		for index, item := range node.Indices {
			indices[index] = s.qualified(item)
		}
		return &ast.IndexListExpr{X: s.qualified(node.X), Indices: indices}
	case *ast.SelectorExpr, *ast.InterfaceType:
		return node
	default:
		panic(fmt.Sprintf("a %T in the signature of a member taking the settings", expression))
	}
}
