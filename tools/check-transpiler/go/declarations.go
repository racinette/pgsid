package transpiler

import (
	"bytes"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/format"
	"go/parser"
	"go/token"
	slashpath "path"
	"sort"
	"strconv"
	"strings"
)

// Declaration is one top-level declaration of the translated runtime, with what keeping it
// requires: the runtime names it uses, which are unique over all packages, and the packages it
// imports.
type Declaration struct {
	Package string `json:"package"`
	// The maintained source it was translated from; none for the language runtime.
	File       string   `json:"file,omitempty"`
	Names      []string `json:"names"`
	References []string `json:"references"`
	Imports    []string `json:"imports"`
	Source     string   `json:"source"`
}

func sortedNames(names map[string]bool) []string {
	sorted := make([]string, 0, len(names))
	for name := range names {
		sorted = append(sorted, name)
	}
	sort.Strings(sorted)
	return sorted
}

func importedNames(declarations []ast.Decl) (map[string]string, error) {
	imported := make(map[string]string)
	for _, declaration := range declarations {
		group, ok := declaration.(*ast.GenDecl)
		if !ok || group.Tok != token.IMPORT {
			continue
		}
		for _, specification := range group.Specs {
			specification := specification.(*ast.ImportSpec)
			value, err := strconv.Unquote(specification.Path.Value)
			if err != nil {
				return nil, err
			}
			name := slashpath.Base(value)
			if specification.Name != nil {
				name = specification.Name.Name
			}
			if name == "." {
				return nil, fmt.Errorf("import %s hides which names it provides", value)
			}
			imported[name] = value
		}
	}
	return imported, nil
}

// inspectImportedNames visits each name selected from an imported package; a local declaration
// that shadows the package is not one.
func inspectImportedNames(node ast.Node, imported map[string]string, visit func(path, name string)) {
	ast.Inspect(node, func(node ast.Node) bool {
		selector, ok := node.(*ast.SelectorExpr)
		if !ok {
			return true
		}
		if identifier, ok := selector.X.(*ast.Ident); ok && identifier.Obj == nil {
			if path, ok := imported[identifier.Name]; ok {
				visit(path, selector.Sel.Name)
			}
		}
		return true
	})
}

// moduleDeclarations lists a module's declarations. A declaration that takes effect without being
// named could not be left out by following names, so none may exist. A constant group stays one
// declaration because its values count from its first name.
func moduleDeclarations(fset *token.FileSet, file *ast.File, packageName string, sources []string, named map[ast.Decl]map[string]bool) ([]Declaration, error) {
	imported, err := importedNames(file.Decls)
	if err != nil {
		return nil, err
	}
	declarations := make([]Declaration, 0, len(file.Decls))
	for index, declaration := range file.Decls {
		if group, ok := declaration.(*ast.GenDecl); ok && group.Tok == token.IMPORT {
			continue
		}
		if function, ok := declaration.(*ast.FuncDecl); ok && function.Recv != nil {
			return nil, fmt.Errorf("runtime method %s is reached without its name", function.Name.Name)
		}
		own := make(map[string]bool)
		collectDeclarationNames([]ast.Decl{declaration}, own)
		if own["init"] || own["_"] {
			return nil, fmt.Errorf("a runtime declaration of %s takes effect without being named", packageName)
		}
		references := make(map[string]bool)
		for name := range named[declaration] {
			if !own[name] {
				references[name] = true
			}
		}
		packages := make(map[string]bool)
		inspectImportedNames(declaration, imported, func(path, _ string) { packages[path] = true })
		var source bytes.Buffer
		if err := format.Node(&source, fset, declaration); err != nil {
			return nil, err
		}
		declarations = append(declarations, Declaration{
			Package: packageName, File: sources[index], Names: sortedNames(own),
			References: sortedNames(references), Imports: sortedNames(packages), Source: source.String(),
		})
	}
	return declarations, nil
}

type referencesInput struct {
	// Go files, and the import path whose packages are asked about.
	Sources    []string `json:"sources"`
	ImportPath string   `json:"importPath"`
}

// Reference is a name a Go file selects from a package beneath the import path.
type Reference struct {
	Package string `json:"package"`
	Name    string `json:"name"`
}

// References lists what Go files select from the packages beneath an import path.
func References(input []byte) ([]byte, error) {
	decoder := json.NewDecoder(bytes.NewReader(input))
	decoder.DisallowUnknownFields()
	var request referencesInput
	if err := decoder.Decode(&request); err != nil {
		return nil, err
	}
	found := make(map[Reference]bool)
	for _, source := range request.Sources {
		file, err := parser.ParseFile(token.NewFileSet(), "consumer.go", source, 0)
		if err != nil {
			return nil, err
		}
		imported, err := importedNames(file.Decls)
		if err != nil {
			return nil, err
		}
		for name, path := range imported {
			packageName, beneath := strings.CutPrefix(path, request.ImportPath+"/")
			if beneath {
				imported[name] = packageName
			} else {
				delete(imported, name)
			}
		}
		inspectImportedNames(file, imported, func(packageName, name string) {
			found[Reference{Package: packageName, Name: name}] = true
		})
	}
	references := make([]Reference, 0, len(found))
	for reference := range found {
		references = append(references, reference)
	}
	sort.Slice(references, func(left, right int) bool {
		if references[left].Package != references[right].Package {
			return references[left].Package < references[right].Package
		}
		return references[left].Name < references[right].Name
	})
	return json.Marshal(references)
}

type declaredInput struct {
	// Go files, each read on its own.
	Sources []string `json:"sources"`
}

// Declared lists, for each Go file, the names it declares in its package's scope: its functions,
// types, constants and variables, a method being in its type's scope rather than the package's.
func Declared(input []byte) ([]byte, error) {
	decoder := json.NewDecoder(bytes.NewReader(input))
	decoder.DisallowUnknownFields()
	var request declaredInput
	if err := decoder.Decode(&request); err != nil {
		return nil, err
	}
	declared := make([][]string, 0, len(request.Sources))
	for _, source := range request.Sources {
		file, err := parser.ParseFile(token.NewFileSet(), "declared.go", source, parser.SkipObjectResolution)
		if err != nil {
			return nil, err
		}
		names := make(map[string]bool)
		for _, declaration := range file.Decls {
			if function, ok := declaration.(*ast.FuncDecl); ok && function.Recv != nil {
				continue
			}
			collectDeclarationNames([]ast.Decl{declaration}, names)
		}
		// The blank name declares nothing, and init functions are not in the package's scope.
		delete(names, "_")
		delete(names, "init")
		declared = append(declared, sortedNames(names))
	}
	return json.Marshal(declared)
}
