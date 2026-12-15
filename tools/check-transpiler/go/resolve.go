package transpiler

import (
	"fmt"
	"go/ast"
	"go/token"
)

// checkResolver reads the scopes of generated checks as go/parser resolves a file holding them
// beside a declaration of every top-level name: an identifier names the innermost local declared
// before it, and otherwise the top-level declaration of its name. Selected names and composite
// literal keys name no declaration of the file. A construct whose scoping it does not model is a
// contract violation, so a change to the checks' shape cannot resolve differently unnoticed.
type checkResolver struct {
	topLevel map[string]string
	scopes   []map[string]bool
	resolved map[*ast.Ident]string
	local    map[*ast.Ident]bool
	// Each expression place holding an identifier that names a top-level declaration.
	places []*ast.Expr
}

// resolveChecks maps each identifier of the declarations that names a top-level declaration to
// that name, and lists the expression places holding such identifiers, which qualification
// rewrites. `topLevel` holds every top-level name with its module.
func resolveChecks(declarations []ast.Decl, topLevel map[string]string) (map[*ast.Ident]string, []*ast.Expr) {
	r := &checkResolver{topLevel: topLevel, resolved: make(map[*ast.Ident]string), local: make(map[*ast.Ident]bool)}
	for _, declaration := range declarations {
		r.declaration(declaration)
	}
	return r.resolved, r.places
}

func (r *checkResolver) topLevelName(identifier *ast.Ident) {
	if r.local[identifier] || (r.resolved[identifier] != "" && r.resolved[identifier] != identifier.Name) {
		reject(fmt.Sprintf("identifier %s is placed where it resolves differently", identifier.Name))
	}
	r.resolved[identifier] = identifier.Name
}

func (r *checkResolver) localName(identifier *ast.Ident) {
	if _, ok := r.resolved[identifier]; ok {
		reject(fmt.Sprintf("identifier %s is placed where it resolves differently", identifier.Name))
	}
	r.local[identifier] = true
}

func (r *checkResolver) declare(identifier *ast.Ident) {
	r.localName(identifier)
	if identifier.Name != "_" {
		r.scopes[len(r.scopes)-1][identifier.Name] = true
	}
}

func (r *checkResolver) open()  { r.scopes = append(r.scopes, make(map[string]bool)) }
func (r *checkResolver) close() { r.scopes = r.scopes[:len(r.scopes)-1] }

func (r *checkResolver) declaration(declaration ast.Decl) {
	switch declaration := declaration.(type) {
	case *ast.FuncDecl:
		if declaration.Recv != nil || declaration.Type.TypeParams != nil || declaration.Body == nil {
			reject("generated check function " + declaration.Name.Name + " is outside the resolved shapes")
		}
		r.topLevelName(declaration.Name)
		// Parameter and result types resolve before the parameters are declared.
		for _, list := range []*ast.FieldList{declaration.Type.Params, declaration.Type.Results} {
			if list != nil {
				for _, field := range list.List {
					r.expression(&field.Type)
				}
			}
		}
		r.open()
		for _, list := range []*ast.FieldList{declaration.Type.Params, declaration.Type.Results} {
			if list != nil {
				for _, field := range list.List {
					for _, name := range field.Names {
						r.declare(name)
					}
				}
			}
		}
		// The body shares the function's scope.
		r.statements(declaration.Body.List)
		r.close()
	case *ast.GenDecl:
		if declaration.Tok != token.CONST && declaration.Tok != token.VAR {
			reject("generated checks declare a " + declaration.Tok.String())
		}
		for _, spec := range declaration.Specs {
			value := spec.(*ast.ValueSpec)
			r.expressions(value.Values)
			r.expression(&value.Type)
			for _, name := range value.Names {
				r.topLevelName(name)
			}
		}
	default:
		reject(fmt.Sprintf("generated checks hold a %T", declaration))
	}
}

func (r *checkResolver) statements(statements []ast.Stmt) {
	for _, statement := range statements {
		r.statement(statement)
	}
}

func (r *checkResolver) statement(statement ast.Stmt) {
	switch statement := statement.(type) {
	case nil:
	case *ast.BlockStmt:
		r.open()
		r.statements(statement.List)
		r.close()
	case *ast.AssignStmt:
		r.expressions(statement.Rhs)
		if statement.Tok != token.DEFINE {
			r.expressions(statement.Lhs)
			return
		}
		for _, left := range statement.Lhs {
			identifier, ok := left.(*ast.Ident)
			if !ok {
				reject("generated checks declare a variable through an expression")
			}
			r.declare(identifier)
		}
	case *ast.ExprStmt:
		r.expression(&statement.X)
	case *ast.IncDecStmt:
		r.expression(&statement.X)
	case *ast.ReturnStmt:
		r.expressions(statement.Results)
	case *ast.BranchStmt:
		if statement.Label != nil {
			reject("generated checks branch to a label")
		}
	case *ast.IfStmt:
		r.open()
		r.statement(statement.Init)
		r.expression(&statement.Cond)
		r.statement(statement.Body)
		r.statement(statement.Else)
		r.close()
	case *ast.ForStmt:
		r.open()
		r.statement(statement.Init)
		r.expression(&statement.Cond)
		r.statement(statement.Post)
		r.statement(statement.Body)
		r.close()
	case *ast.SwitchStmt:
		r.open()
		r.statement(statement.Init)
		r.expression(&statement.Tag)
		for _, clause := range statement.Body.List {
			clause := clause.(*ast.CaseClause)
			r.expressions(clause.List)
			r.open()
			r.statements(clause.Body)
			r.close()
		}
		r.close()
	default:
		reject(fmt.Sprintf("generated checks hold a %T", statement))
	}
}

func (r *checkResolver) expressions(expressions []ast.Expr) {
	for index := range expressions {
		r.expression(&expressions[index])
	}
}

func (r *checkResolver) expression(place *ast.Expr) {
	switch expression := (*place).(type) {
	case nil:
	case *ast.Ident:
		if expression.Name == "_" {
			r.localName(expression)
			return
		}
		for index := len(r.scopes) - 1; index >= 0; index-- {
			if r.scopes[index][expression.Name] {
				r.localName(expression)
				return
			}
		}
		if r.topLevel[expression.Name] != "" {
			r.topLevelName(expression)
			r.places = append(r.places, place)
		}
	case *ast.BasicLit:
	case *ast.CompositeLit:
		r.expression(&expression.Type)
		for index, element := range expression.Elts {
			if pair, ok := element.(*ast.KeyValueExpr); ok {
				if _, named := pair.Key.(*ast.Ident); !named {
					r.expression(&pair.Key)
				}
				r.expression(&pair.Value)
				continue
			}
			r.expression(&expression.Elts[index])
		}
	case *ast.SelectorExpr:
		r.expression(&expression.X)
	case *ast.CallExpr:
		r.expression(&expression.Fun)
		r.expressions(expression.Args)
	case *ast.IndexExpr:
		r.expression(&expression.X)
		r.expression(&expression.Index)
	case *ast.SliceExpr:
		r.expression(&expression.X)
		r.expression(&expression.Low)
		r.expression(&expression.High)
		r.expression(&expression.Max)
	case *ast.BinaryExpr:
		r.expression(&expression.X)
		r.expression(&expression.Y)
	case *ast.UnaryExpr:
		r.expression(&expression.X)
	case *ast.ParenExpr:
		r.expression(&expression.X)
	case *ast.StarExpr:
		r.expression(&expression.X)
	case *ast.ArrayType:
		r.expression(&expression.Len)
		r.expression(&expression.Elt)
	case *ast.MapType:
		r.expression(&expression.Key)
		r.expression(&expression.Value)
	default:
		reject(fmt.Sprintf("generated checks hold a %T", expression))
	}
}
