package transpiler

import (
	"go/ast"
	"go/token"
	"strconv"
	"strings"
)

func goIdent(name string) *ast.Ident { return ast.NewIdent(name) }

// A struct's synthesized copy helper is exported exactly when the struct is, so the helper is
// usable wherever the type is and the package surface follows declarations alone.
func copyHelperName(generated string) string {
	if token.IsExported(generated) {
		return "Copy" + generated
	}
	return "copy" + generated
}

// A record that holds bytes is compared by a helper, exported as its copy helper is.
func equalHelperName(generated string) string {
	if token.IsExported(generated) {
		return "Equal" + generated
	}
	return "equal" + generated
}

// Whether two values of a type are equal: bytes by their contents, a record that holds bytes by
// its helper, and anything else as Go compares it.
func (g *generator) goEqual(left ast.Expr, right ast.Expr, valueType *node) ast.Expr {
	if isBytes(valueType) {
		return goCall("EqualBytes", left, right)
	}
	if valueType != nil && valueType.Kind == "path" && g.byteEquality[path(valueType)] {
		return goCall(equalHelperName(g.name(path(valueType))), left, right)
	}
	if _, composite := left.(*ast.CompositeLit); composite {
		left = &ast.ParenExpr{X: left}
	}
	if _, composite := right.(*ast.CompositeLit); composite {
		right = &ast.ParenExpr{X: right}
	}
	return &ast.BinaryExpr{X: left, Op: token.EQL, Y: right}
}

func goCall(name string, arguments ...ast.Expr) ast.Expr {
	return &ast.CallExpr{Fun: goIdent(name), Args: arguments}
}

func goSelect(base ast.Expr, member string) ast.Expr {
	return &ast.SelectorExpr{X: base, Sel: goIdent(member)}
}

func goKey(name string, value ast.Expr) ast.Expr {
	return &ast.KeyValueExpr{Key: goIdent(name), Value: value}
}

func goComposite(name string, fields ...ast.Expr) ast.Expr {
	return &ast.CompositeLit{Type: goIdent(name), Elts: fields}
}

func goInteger(value string) ast.Expr {
	return &ast.BasicLit{Kind: token.INT, Value: value}
}

func goString(value string) ast.Expr {
	return &ast.BasicLit{Kind: token.STRING, Value: strconv.Quote(value)}
}

func goAssign(left ast.Expr, right ast.Expr, operation token.Token) ast.Stmt {
	return &ast.AssignStmt{Lhs: []ast.Expr{left}, Tok: operation, Rhs: []ast.Expr{right}}
}

func goFunction(name string, parameters []*ast.Field, result ast.Expr, statements []ast.Stmt) ast.Decl {
	return &ast.FuncDecl{
		Name: goIdent(name),
		Type: &ast.FuncType{Params: &ast.FieldList{List: parameters}, Results: &ast.FieldList{List: []*ast.Field{{Type: result}}}},
		Body: &ast.BlockStmt{List: statements},
	}
}

func (g *generator) goType(value *node) ast.Expr {
	if value == nil {
		reject("missing type")
	}
	if value.Kind == "reference" {
		if value.cold().Inner.Kind == "slice" {
			return &ast.ArrayType{Elt: g.goType(value.cold().Inner.cold().Inner)}
		}
		if isBytes(value) {
			return g.goType(value.cold().Inner)
		}
		if path(value.cold().Inner) == "str" {
			return goIdent("string")
		}
		if g.structs[path(value.cold().Inner)] != nil {
			return &ast.StarExpr{X: g.goType(value.cold().Inner)}
		}
		reject("unsupported reference type")
	}
	if value.Kind != "path" {
		reject("unsupported type kind " + value.Kind)
	}
	name := path(value)
	if len(value.cold().TypeArguments) != 0 {
		if name != "Vec" || len(value.cold().TypeArguments) != 1 {
			reject("unsupported generic type")
		}
		switch path(value.cold().TypeArguments[0]) {
		case "char":
			return &ast.ArrayType{Elt: goIdent("rune")}
		case "usize":
			return &ast.ArrayType{Elt: goIdent("int")}
		case "u8":
			return &ast.ArrayType{Elt: goIdent("byte")}
		default:
			if g.types[path(value.cold().TypeArguments[0])] {
				return &ast.ArrayType{Elt: g.goType(value.cold().TypeArguments[0])}
			}
			reject("unsupported vector element type")
			return nil
		}
	}
	switch name {
	case "u8":
		return goIdent("byte")
	case "u16":
		return goIdent("uint16")
	case "usize", "u32", "i32":
		return goIdent("int")
	case "i64":
		return goIdent("int64")
	case "f64":
		return goIdent("float64")
	case "bool":
		return goIdent("bool")
	case "char":
		return goIdent("rune")
	case "str", "String":
		return goIdent("string")
	default:
		if g.types[name] {
			return goIdent(g.name(name))
		}
		reject("unsupported type " + name)
		return nil
	}
}

func (g *generator) goDetach(value ast.Expr, valueType *node) ast.Expr {
	// Bytes are shared: nothing writes them in place.
	if isBytes(valueType) {
		return value
	}
	if valueType.Kind == "reference" {
		name := path(valueType.cold().Inner)
		if name == "str" {
			return goCall("CheckedString", value)
		}
		structure := g.structs[name]
		if structure == nil {
			reject("unsupported borrowed type")
		}
		// An immutable record is shared wherever it is reached, as it is where it is owned, and
		// has no copy helper.
		if opaqueStruct(structure) || g.immutable[name] {
			return goCall("CheckedOpaqueBorrow", value)
		}
		return goCall("CheckedBorrowed", value, g.copyHelper(name))
	}
	name := path(valueType)
	if g.immutable[name] {
		return value
	}
	switch name {
	case "usize", "u32":
		return goCall("CheckedIndex", value)
	case "i32":
		return goCall("CheckedI32", value)
	case "i64":
		return value
	case "String":
		return goCall("CheckedString", value)
	case "char":
		return goCall("CheckedChar", value)
	case "Vec":
		if len(valueType.cold().TypeArguments) == 1 && path(valueType.cold().TypeArguments[0]) == "usize" {
			return goCall("CheckedIndices", value)
		}
		if len(valueType.cold().TypeArguments) == 1 && path(valueType.cold().TypeArguments[0]) == "char" {
			return goCall("CheckedChars", value)
		}
		if len(valueType.cold().TypeArguments) == 1 && g.types[path(valueType.cold().TypeArguments[0])] {
			return goCall("CheckedStructs", value, g.copyHelper(path(valueType.cold().TypeArguments[0])))
		}
		reject("unsupported vector element type")
		return nil
	default:
		if g.types[name] {
			return &ast.CallExpr{Fun: g.copyHelper(name), Args: []ast.Expr{value}}
		}
		return value
	}
}

// The copy helper of a record, which the record's declaration carries unless the record is shared
// rather than copied: a call to one no translation declares is refused here, before the Go
// compiler reads the output.
func (g *generator) copyHelper(name string) ast.Expr {
	if !g.declaresCopy(name) {
		reject("CHECK evaluators copy " + name + ", whose translation declares no copy")
	}
	return goIdent(copyHelperName(g.name(name)))
}

// Whether a record's declaration carries its copy helper: an immutable value is shared rather than
// copied, but where vectors of it are copied.
func (g *generator) declaresCopy(name string) bool {
	return !g.immutable[name] || g.vectorElements[name]
}

func goTextBuffer(value ast.Expr) ast.Expr {
	return goCall("NewTextBuffer", value)
}

func (g *generator) goTextBinding(value *node) ast.Expr {
	if value != nil && value.Kind == "path" && len(value.Segments) == 1 {
		name := value.Segments[0]
		if local := g.localTypes[name]; local != nil && local.stringBuilder {
			return goIdent(g.locals[name])
		}
	}
	return nil
}

func (g *generator) markTextBuilder(name string) {
	value := *g.localTypes[name]
	value.stringBuilder = true
	g.localTypes[name] = &value
}

func (g *generator) goExpression(value *node) ast.Expr {
	if value == nil {
		reject("missing expression")
	}
	switch value.Kind {
	case "path":
		if len(value.Segments) == 1 {
			name := value.Segments[0]
			if generated, ok := g.locals[name]; ok {
				if g.goTextBinding(value) != nil {
					return goCall("string", goIdent(generated))
				}
				return goIdent(generated)
			}
			return goIdent(g.name(name))
		}
		if len(value.Segments) == 2 {
			name, variantName := value.Segments[0], value.Segments[1]
			for _, variant := range g.enums[name] {
				if variant.Name == variantName && variant.Payload == nil {
					return goComposite(g.name(name), goKey(g.enumKindField(name), goIdent(g.name(name)+variantName)))
				}
			}
		}
		reject("unknown path " + strings.Join(value.Segments, "::"))
	case "index-from-signed":
		return goCall("IndexFromI32", g.goExpression(value.Value), g.goExpression(value.cold().Fallback))
	case "float-from-text":
		return goCall("F64FromText", g.goExpression(value.Value), g.goExpression(value.cold().Fallback))
	case "float-bits":
		helper := map[string]string{"decode-double": "F64FromI64Bits", "encode-double": "F64ToI64Bits", "decode-single": "F32FromI32Bits", "encode-single": "F32ToI32Bits"}[value.cold().Operation]
		if helper == "" {
			reject("unknown float bit conversion")
		}
		return goCall(helper, g.goExpression(value.Value))
	case "float":
		parsed, err := strconv.ParseFloat(value.Digits, 64)
		if err != nil {
			reject("invalid f64 literal")
		}
		if parsed == 0 && strings.HasPrefix(value.Digits, "-") {
			return goCall("F64Negate", goCall("float64", &ast.BasicLit{Kind: token.FLOAT, Value: strings.TrimPrefix(value.Digits, "-")}))
		}
		return goCall("float64", &ast.BasicLit{Kind: token.FLOAT, Value: value.Digits})
	case "integer":
		if value.cold().IntegerType == "i64" {
			return goCall("int64", goInteger(value.Digits))
		}
		return goInteger(value.Digits)
	case "character-from-codepoint":
		return goCall("CharacterFromI32", g.goExpression(value.Value), g.goExpression(value.cold().Fallback))
	case "character":
		characters := []rune(value.cold().Scalar)
		if len(characters) != 1 {
			reject("character literal must be one Unicode scalar")
		}
		return &ast.BasicLit{Kind: token.CHAR, Value: strconv.QuoteRune(characters[0])}
	case "boolean":
		if value.Boolean {
			return goIdent("true")
		}
		return goIdent("false")
	case "string":
		return &ast.BasicLit{Kind: token.STRING, Value: strconv.Quote(value.cold().Text)}
	case "parenthesized":
		return &ast.ParenExpr{X: g.goExpression(value.cold().Inner)}
	case "borrow":
		if isBytes(g.inferType(value.Value)) {
			return g.goExpression(value.Value)
		}
		return &ast.UnaryExpr{Op: token.AND, X: g.goExpression(value.Value)}
	case "unary":
		if value.cold().Operator != "negate" {
			reject("unsupported unary operator")
		}
		if path(g.inferType(value.Value)) == "f64" {
			return goCall("F64Negate", g.goExpression(value.Value))
		}
		return goCall("CheckedSignedNegate", g.goExpression(value.Value))
	case "cast":
		switch path(value.cold().TargetType) {
		case "u8":
			return goCall("ToByte", g.goExpression(value.Value))
		case "f64":
			return goCall("float64", g.goExpression(value.Value))
		case "i32":
			if path(g.inferType(value.Value)) == "f64" {
				return goCall("F64ToI32", g.goExpression(value.Value))
			}
			if path(g.inferType(value.Value)) == "char" {
				return goCall("int", goCall("CheckedChar", g.goExpression(value.Value)))
			}
			return goCall("int", goCall("int32", g.goExpression(value.Value)))
		case "i64":
			return goCall("int64", goCall("CheckedI32", g.goExpression(value.Value)))
		case "u32":
			return goCall("int", goCall("CheckedChar", g.goExpression(value.Value)))
		case "usize":
			if source := path(g.inferType(value.Value)); source == "u16" || source == "u8" {
				return goCall("CheckedIndex", goCall("int", g.goExpression(value.Value)))
			}
			return goCall("CheckedIndex", g.goExpression(value.Value))
		default:
			reject("unsupported cast target")
		}
	case "binary":
		left, right := g.goExpression(value.Left), g.goExpression(value.Right)
		if (value.cold().Operator == "add" || value.cold().Operator == "subtract" || value.cold().Operator == "multiply" || value.cold().Operator == "divide") && path(g.inferType(value.Left)) == "f64" {
			helpers := map[string]string{"add": "F64Add", "subtract": "F64Subtract", "multiply": "F64Multiply", "divide": "F64Divide"}
			if helper, ok := helpers[value.cold().Operator]; ok {
				return goCall(helper, left, right)
			}
		}
		if (value.cold().Operator == "multiply" || value.cold().Operator == "add" || value.cold().Operator == "subtract" || value.cold().Operator == "divide" || value.cold().Operator == "remainder") && path(g.inferType(value.Left)) == "i64" {
			switch value.cold().Operator {
			case "multiply":
				return goCall("CheckedI64Multiply", left, right)
			case "add":
				return goCall("CheckedI64Add", left, right)
			case "subtract":
				return goCall("CheckedI64Subtract", left, right)
			case "divide":
				return goCall("CheckedI64Divide", left, right)
			case "remainder":
				return goCall("CheckedI64Remainder", left, right)
			}
		}
		switch value.cold().Operator {
		case "multiply":
			return goCall("CheckedSignedMultiply", left, right)
		case "divide":
			return goCall("CheckedSignedDivide", left, right)
		case "remainder":
			return goCall("CheckedSignedRemainder", left, right)
		case "add":
			signed := path(g.inferType(value.Left)) == "i32" || path(g.inferType(value.Right)) == "i32"
			if signed {
				return goCall("CheckedSignedAdd", left, right)
			}
			return goCall("CheckedAdd", left, right)
		case "subtract":
			signed := path(g.inferType(value.Left)) == "i32" || path(g.inferType(value.Right)) == "i32"
			if signed {
				return goCall("CheckedSignedSubtract", left, right)
			}
			return goCall("CheckedSubtract", left, right)
		}
		operators := map[string]token.Token{
			"less-than": token.LSS, "less-or-equal": token.LEQ,
			"greater-than": token.GTR, "greater-or-equal": token.GEQ,
			"equal": token.EQL, "not-equal": token.NEQ,
			"and": token.LAND, "or": token.LOR,
		}
		operator, ok := operators[value.cold().Operator]
		if !ok {
			reject("expression operator needs statement lowering: " + value.cold().Operator)
		}
		if operator == token.EQL || operator == token.NEQ {
			operandType := g.inferType(value.Left)
			if operandType == nil {
				operandType = g.inferType(value.Right)
			}
			if isBytes(operandType) || (operandType != nil && operandType.Kind == "path" && g.byteEquality[path(operandType)]) {
				equal := g.goEqual(left, right, operandType)
				if operator == token.NEQ {
					return &ast.UnaryExpr{Op: token.NOT, X: equal}
				}
				return equal
			}
		}
		if _, composite := left.(*ast.CompositeLit); composite {
			left = &ast.ParenExpr{X: left}
		}
		if _, composite := right.(*ast.CompositeLit); composite {
			right = &ast.ParenExpr{X: right}
		}
		return &ast.BinaryExpr{X: left, Op: operator, Y: right}
	case "field":
		return goSelect(g.goExpression(value.cold().Base), g.fieldName(g.fieldOwner(value.cold().Base), value.cold().Member))
	case "index":
		return &ast.IndexExpr{X: g.goExpression(value.cold().Base), Index: g.goExpression(value.cold().Index)}
	case "method-call":
		switch {
		case value.Method == "abs" && len(value.Arguments) == 0:
			return goCall("F64Abs", g.goExpression(value.Receiver))
		case value.Method == "sqrt" && len(value.Arguments) == 0:
			return goCall("F64Sqrt", g.goExpression(value.Receiver))
		case value.Method == "clone":
			return g.goDetach(g.goExpression(value.Receiver), g.inferType(value.Receiver))
		case value.Method == "to_owned" || value.Method == "as_str":
			return g.goExpression(value.Receiver)
		case value.Method == "len" && len(value.Arguments) == 0:
			return goCall("len", g.goExpression(value.Receiver))
		case value.Method == "to_ascii_lowercase" && len(value.Arguments) == 0:
			return goCall("AsciiLowercase", g.goExpression(value.Receiver))
		case value.Method == "collect" && len(value.Arguments) == 0 && value.Receiver != nil && value.Receiver.Kind == "method-call" && value.Receiver.Method == "chars" && len(value.Receiver.Arguments) == 0:
			return &ast.CallExpr{Fun: &ast.ArrayType{Elt: goIdent("rune")}, Args: []ast.Expr{g.goExpression(value.Receiver.Receiver)}}
		}
		reject("unsupported method " + value.Method)
	case "struct-literal":
		name := strings.Join(value.cold().Path, "::")
		fields := make([]ast.Expr, 0, len(value.cold().Fields))
		for _, field := range value.cold().Fields {
			fields = append(fields, goKey(g.fieldName(name, field.Name), g.goExpression(field.Value)))
		}
		return goComposite(g.name(name), fields...)
	case "call":
		if value.Callee != nil && len(value.Callee.Segments) == 2 && value.Callee.Segments[0] == "String" && value.Callee.Segments[1] == "new" && len(value.Arguments) == 0 {
			return &ast.BasicLit{Kind: token.STRING, Value: "\"\""}
		}
		if value.Callee != nil && len(value.Callee.Segments) == 2 && value.Callee.Segments[0] == "Vec" && value.Callee.Segments[1] == "new" && len(value.Arguments) == 0 {
			return &ast.CompositeLit{Type: &ast.ArrayType{Elt: goIdent("int")}}
		}
		if value.Callee != nil && value.Callee.Kind == "path" && len(value.Callee.Segments) == 1 {
			name := value.Callee.Segments[0]
			function := g.functions[name]
			if function == nil || len(function.cold().Parameters) != len(value.Arguments) {
				reject("unknown function or wrong argument count " + name)
			}
			arguments := make([]ast.Expr, 0, len(value.Arguments))
			for _, argument := range value.Arguments {
				arguments = append(arguments, g.goExpression(argument))
			}
			return goCall(g.name(name), arguments...)
		}
		if value.Callee == nil || value.Callee.Kind != "path" || len(value.Callee.Segments) != 2 || len(value.Arguments) != 1 {
			reject("unsupported call")
		}
		name, variantName := value.Callee.Segments[0], value.Callee.Segments[1]
		for _, variant := range g.enums[name] {
			if variant.Name == variantName && variant.Payload != nil {
				return goComposite(g.name(name),
					goKey(g.enumKindField(name), goIdent(g.name(name)+variantName)),
					goKey(g.enumPayloadField(name, variantName), g.goExpression(value.Arguments[0])))
			}
		}
		reject("unknown payload variant " + name + "::" + variantName)
	default:
		reject("expression needs statement lowering: " + value.Kind)
	}
	return nil
}

func (g *generator) crateRecordTransfer(value *node, destination *node) bool {
	structure := g.structs[path(destination)]
	if structure == nil || !hasDerive(structure, "Clone") || hasDerive(structure, "Copy") || value == nil || value.Kind != "call" || value.Callee == nil || len(value.Callee.Segments) != 1 {
		return false
	}
	function := g.functions[value.Callee.Segments[0]]
	return function != nil && function.cold().Visibility == "crate" && path(function.cold().ReturnType) == path(destination)
}

func (g *generator) goStatements(statements []*node) []ast.Stmt {
	result := make([]ast.Stmt, 0, len(statements))
	for index, statement := range statements {
		if statement == nil {
			reject("missing statement")
		}
		if statement.Kind == "local" {
			generated := casedName(statement.Binding.Name, false)
			value := g.goExpression(statement.Initializer)
			if statement.Type != nil && path(statement.Type) == "Vec" && len(statement.Type.cold().TypeArguments) == 1 && statement.Initializer.Kind == "call" && statement.Initializer.Callee != nil && len(statement.Initializer.Callee.Segments) == 2 && statement.Initializer.Callee.Segments[0] == "Vec" && statement.Initializer.Callee.Segments[1] == "new" {
				value = &ast.CompositeLit{Type: g.goType(statement.Type)}
			}
			if statement.Type != nil {
				g.localTypes[statement.Binding.Name] = statement.Type
			} else {
				g.localTypes[statement.Binding.Name] = g.inferType(statement.Initializer)
			}
			g.locals[statement.Binding.Name] = generated
			if inherited := g.localTypes[statement.Binding.Name]; inherited.stringBuilder {
				local := *inherited
				local.stringBuilder = false
				g.localTypes[statement.Binding.Name] = &local
			}
			if bound := g.localTypes[statement.Binding.Name]; statement.Binding.Mutable && bound != nil && bound.Kind == "path" && path(bound) == "String" {
				g.markTextBuilder(statement.Binding.Name)
				value = goTextBuffer(value)
			}
			// Bytes a local appends to start from a slice of their own capacity, unless they are new.
			if _, fresh := value.(*ast.CompositeLit); statement.Binding.Mutable && !fresh && isBytes(g.localTypes[statement.Binding.Name]) {
				value = goCall("ByteBuilder", value)
			}
			result = append(result, goAssign(goIdent(generated), value, token.DEFINE))
			if strings.HasPrefix(statement.Binding.Name, "_") {
				result = append(result, goAssign(goIdent("_"), goIdent(generated), token.ASSIGN))
			}
			continue
		}
		if statement.Kind != "expression" || statement.Value == nil {
			reject("unsupported statement")
		}
		value := statement.Value
		switch value.Kind {
		case "return":
			result = append(result, &ast.ReturnStmt{Results: []ast.Expr{g.goExpression(value.Value)}})
		case "break":
			result = append(result, &ast.BranchStmt{Tok: token.BREAK})
		case "assign":
			if buffer := g.goTextBinding(value.Left); buffer != nil {
				result = append(result, goAssign(buffer, goTextBuffer(g.goExpression(value.Right)), token.ASSIGN))
			} else {
				destination := g.inferType(value.Left)
				assigned := g.goExpression(value.Right)
				if isBytes(destination) {
					assigned = goCall("ByteBuilder", assigned)
				} else if !g.crateRecordTransfer(value.Right, destination) {
					assigned = g.goDetach(assigned, destination)
				}
				result = append(result, goAssign(g.goExpression(value.Left), assigned, token.ASSIGN))
			}
		case "method-call":
			if (value.Method == "push" || value.Method == "push_str") && path(g.inferType(value.Receiver)) == "String" {
				receiver := g.goExpression(value.Receiver)
				argument := g.goExpression(value.Arguments[0])
				if value.Method == "push" {
					argument = goCall("string", goCall("CheckedChar", argument))
				}
				if buffer := g.goTextBinding(value.Receiver); buffer != nil {
					appended := &ast.CallExpr{Fun: goIdent("append"), Args: []ast.Expr{buffer, argument}, Ellipsis: 1}
					result = append(result, goAssign(buffer, appended, token.ASSIGN))
				} else {
					result = append(result, goAssign(receiver, &ast.BinaryExpr{X: receiver, Op: token.ADD, Y: argument}, token.ASSIGN))
				}
				continue
			}
			if value.Method == "push" && len(value.Arguments) == 1 {
				receiver := g.goExpression(value.Receiver)
				result = append(result, &ast.ExprStmt{X: goCall("CheckedAdd", goCall("len", receiver), goInteger("1"))})
				receiverType := g.inferType(value.Receiver)
				if receiverType == nil || path(receiverType) != "Vec" || len(receiverType.cold().TypeArguments) != 1 {
					reject("push receiver is not a vector")
				}
				element := receiverType.cold().TypeArguments[0]
				result = append(result, goAssign(receiver, goCall("append", receiver, g.goDetach(g.goExpression(value.Arguments[0]), element)), token.ASSIGN))
				continue
			}
			generated := g.goExpression(value)
			if index == len(statements)-1 && !statement.Semicolon {
				result = append(result, &ast.ReturnStmt{Results: []ast.Expr{generated}})
			} else {
				result = append(result, &ast.ExprStmt{X: generated})
			}
		case "if-let":
			if value.cold().Source == nil || value.cold().Source.Kind != "path" || len(value.cold().Source.Segments) != 1 || value.cold().ElseBody != nil {
				reject("if-let source or else branch is outside the AST contract")
			}
			var payload *node
			variantFound := false
			for _, variant := range g.enums[value.cold().EnumName] {
				if variant.Name == value.cold().Variant {
					variantFound = true
					payload = variant.Payload
				}
			}
			if !variantFound || (payload == nil && value.cold().PayloadBinding != nil) || (value.cold().PayloadBinding != nil && *value.cold().PayloadBinding == "") || path(g.inferType(value.cold().Source)) != value.cold().EnumName {
				reject("if-let pattern is not a matching payload enum variant")
			}
			source := g.goExpression(value.cold().Source)
			condition := &ast.BinaryExpr{
				X:  goSelect(source, g.enumKindField(value.cold().EnumName)),
				Op: token.EQL,
				Y:  goIdent(g.name(value.cold().EnumName) + value.cold().Variant),
			}
			originalLocals, originalTypes := g.locals, g.localTypes
			g.locals, g.localTypes = cloneLocals(originalLocals), cloneTypes(originalTypes)
			var body []ast.Stmt
			if value.cold().PayloadBinding != nil {
				binding := *value.cold().PayloadBinding
				generated := casedName(binding, false)
				g.locals[binding] = generated
				g.localTypes[binding] = payload
				body = append(body, goAssign(goIdent(generated), g.goDetach(goSelect(source, g.enumPayloadField(value.cold().EnumName, value.cold().Variant)), payload), token.DEFINE))
				if strings.HasPrefix(binding, "_") {
					body = append(body, goAssign(goIdent("_"), goIdent(generated), token.ASSIGN))
				}
			}
			for _, parameter := range value.cold().Parameters {
				if parameter.Mutable && path(parameter.Type) == "String" {
					original := g.locals[parameter.Name]
					buffer := "_string_" + original
					body = append(body, goAssign(goIdent(buffer), goTextBuffer(goIdent(original)), token.DEFINE))
					g.locals[parameter.Name] = buffer
					g.markTextBuilder(parameter.Name)
				}
			}
			body = append(body, g.goStatements(value.cold().Body)...)
			g.locals, g.localTypes = originalLocals, originalTypes
			result = append(result, &ast.IfStmt{Cond: condition, Body: &ast.BlockStmt{List: body}})
		case "if", "while":
			condition := g.goExpression(value.cold().Condition)
			originalLocals, originalTypes := g.locals, g.localTypes
			g.locals, g.localTypes = cloneLocals(originalLocals), cloneTypes(originalTypes)
			body := g.goStatements(value.cold().Body)
			g.locals, g.localTypes = originalLocals, originalTypes
			if value.Kind == "while" {
				result = append(result, &ast.ForStmt{Cond: condition, Body: &ast.BlockStmt{List: body}})
				continue
			}
			branch := &ast.IfStmt{Cond: condition, Body: &ast.BlockStmt{List: body}}
			if value.cold().ElseBody != nil {
				g.locals, g.localTypes = cloneLocals(originalLocals), cloneTypes(originalTypes)
				alternate := g.goStatements(value.cold().ElseBody)
				if len(alternate) == 1 {
					if continuation, ok := alternate[0].(*ast.IfStmt); ok {
						branch.Else = continuation
					}
				}
				if branch.Else == nil {
					branch.Else = &ast.BlockStmt{List: alternate}
				}
				g.locals, g.localTypes = originalLocals, originalTypes
			}
			result = append(result, branch)
		case "binary":
			if value.cold().Operator == "add-assign" {
				left := g.goExpression(value.Left)
				result = append(result, goAssign(left, goCall("CheckedAdd", left, g.goExpression(value.Right)), token.ASSIGN))
				continue
			}
			fallthrough
		default:
			generated := g.goExpression(value)
			if index == len(statements)-1 && !statement.Semicolon {
				result = append(result, &ast.ReturnStmt{Results: []ast.Expr{generated}})
			} else {
				result = append(result, &ast.ExprStmt{X: generated})
			}
		}
	}
	return result
}

func (g *generator) goItem(value *node) []ast.Decl {
	if value == nil {
		reject("missing item")
	}
	switch value.Kind {
	case "constant":
		if value.Type.Kind == "reference" && value.Type.cold().Inner.Kind == "slice" {
			literal := value.Value.Value
			elements := make([]ast.Expr, 0, len(literal.cold().Elements))
			for _, element := range literal.cold().Elements {
				if element.Kind == "unary" && element.Value.Kind == "integer" {
					elements = append(elements, &ast.UnaryExpr{Op: token.SUB, X: g.goExpression(element.Value)})
				} else {
					elements = append(elements, g.goExpression(element))
				}
			}
			return []ast.Decl{&ast.GenDecl{Tok: token.VAR, Specs: []ast.Spec{&ast.ValueSpec{
				Names: []*ast.Ident{goIdent(g.name(value.cold().Name))}, Values: []ast.Expr{&ast.CompositeLit{Type: g.goType(value.Type), Elts: elements}},
			}}}}
		}
		declarationToken := token.CONST
		if value.Type.Kind == "path" && path(value.Type) == "f64" {
			declarationToken = token.VAR
		}
		return []ast.Decl{&ast.GenDecl{Tok: declarationToken, Specs: []ast.Spec{&ast.ValueSpec{
			Names: []*ast.Ident{goIdent(g.name(value.cold().Name))}, Values: []ast.Expr{g.goExpression(value.Value)},
		}}}}
	case "struct":
		generated := g.name(value.cold().Name)
		fields := make([]*ast.Field, 0, len(value.cold().Fields))
		copyFields := make([]ast.Expr, 0, len(value.cold().Fields))
		for _, field := range value.cold().Fields {
			name := g.fieldName(value.cold().Name, field.Name)
			fields = append(fields, &ast.Field{Names: []*ast.Ident{goIdent(name)}, Type: g.goType(field.Type)})
			copyFields = append(copyFields, goKey(name, g.goDetach(goSelect(goIdent("value"), name), field.Type)))
		}
		structure := &ast.GenDecl{Tok: token.TYPE, Specs: []ast.Spec{&ast.TypeSpec{Name: goIdent(generated), Type: &ast.StructType{Fields: &ast.FieldList{List: fields}}}}}
		declarations := []ast.Decl{structure}
		if g.declaresCopy(value.cold().Name) {
			declarations = append(declarations, goFunction(copyHelperName(generated), []*ast.Field{{Names: []*ast.Ident{goIdent("value")}, Type: goIdent(generated)}}, goIdent(generated), []ast.Stmt{
				&ast.ReturnStmt{Results: []ast.Expr{goComposite(generated, copyFields...)}},
			}))
		}
		if g.byteEquality[value.cold().Name] {
			var equal ast.Expr = goIdent("true")
			for index, field := range value.cold().Fields {
				name := g.fieldName(value.cold().Name, field.Name)
				same := g.goEqual(goSelect(goIdent("left"), name), goSelect(goIdent("right"), name), field.Type)
				if index == 0 {
					equal = same
				} else {
					equal = &ast.BinaryExpr{X: equal, Op: token.LAND, Y: same}
				}
			}
			declarations = append(declarations, goFunction(equalHelperName(generated), []*ast.Field{{Names: []*ast.Ident{goIdent("left"), goIdent("right")}, Type: goIdent(generated)}}, goIdent("bool"), []ast.Stmt{
				&ast.ReturnStmt{Results: []ast.Expr{equal}},
			}))
		}
		return declarations
	case "enum":
		generated := g.name(value.cold().Name)
		kindField := g.enumKindField(value.cold().Name)
		kindType := &ast.GenDecl{Tok: token.TYPE, Specs: []ast.Spec{&ast.TypeSpec{Name: goIdent(generated + "Kind"), Type: goIdent("uint8")}}}
		variants := make([]ast.Spec, 0, len(value.cold().Variants))
		fields := []*ast.Field{{Names: []*ast.Ident{goIdent(kindField)}, Type: goIdent(generated + "Kind")}}
		cases := make([]ast.Stmt, 0, len(value.cold().Variants))
		for index, variant := range value.cold().Variants {
			variantName := generated + variant.Name
			spec := &ast.ValueSpec{Names: []*ast.Ident{goIdent(variantName)}}
			if index == 0 {
				spec.Type = goIdent(generated + "Kind")
				spec.Values = []ast.Expr{goIdent("iota")}
			}
			variants = append(variants, spec)
			values := []ast.Expr{goKey(kindField, goIdent(variantName))}
			if variant.Payload != nil {
				name := g.enumPayloadField(value.cold().Name, variant.Name)
				fields = append(fields, &ast.Field{Names: []*ast.Ident{goIdent(name)}, Type: g.goType(variant.Payload)})
				values = append(values, goKey(name, g.goDetach(goSelect(goIdent("value"), name), variant.Payload)))
			}
			cases = append(cases, &ast.CaseClause{List: []ast.Expr{goIdent(variantName)}, Body: []ast.Stmt{
				&ast.ReturnStmt{Results: []ast.Expr{goComposite(generated, values...)}},
			}})
		}
		constants := &ast.GenDecl{Tok: token.CONST, Lparen: token.Pos(1), Specs: variants}
		structure := &ast.GenDecl{Tok: token.TYPE, Specs: []ast.Spec{&ast.TypeSpec{Name: goIdent(generated), Type: &ast.StructType{Fields: &ast.FieldList{List: fields}}}}}
		declarations := []ast.Decl{kindType, constants, structure}
		if g.declaresCopy(value.cold().Name) {
			declarations = append(declarations, goFunction(copyHelperName(generated), []*ast.Field{{Names: []*ast.Ident{goIdent("value")}, Type: goIdent(generated)}}, goIdent(generated), []ast.Stmt{
				&ast.SwitchStmt{Tag: goSelect(goIdent("value"), kindField), Body: &ast.BlockStmt{List: cases}},
				&ast.ExprStmt{X: goCall("panic", goString("unknown enum variant"))},
			}))
		}
		if g.byteEquality[value.cold().Name] {
			// Two values of one variant are equal where their payloads are, and any two of a
			// variant without one.
			payloads := make([]ast.Stmt, 0, len(value.cold().Variants))
			for _, variant := range value.cold().Variants {
				if variant.Payload == nil {
					continue
				}
				name := g.enumPayloadField(value.cold().Name, variant.Name)
				payloads = append(payloads, &ast.CaseClause{List: []ast.Expr{goIdent(generated + variant.Name)}, Body: []ast.Stmt{
					&ast.ReturnStmt{Results: []ast.Expr{g.goEqual(goSelect(goIdent("left"), name), goSelect(goIdent("right"), name), variant.Payload)}},
				}})
			}
			declarations = append(declarations, goFunction(equalHelperName(generated), []*ast.Field{{Names: []*ast.Ident{goIdent("left"), goIdent("right")}, Type: goIdent(generated)}}, goIdent("bool"), []ast.Stmt{
				&ast.IfStmt{Cond: &ast.BinaryExpr{X: goSelect(goIdent("left"), kindField), Op: token.NEQ, Y: goSelect(goIdent("right"), kindField)}, Body: &ast.BlockStmt{List: []ast.Stmt{&ast.ReturnStmt{Results: []ast.Expr{goIdent("false")}}}}},
				&ast.SwitchStmt{Tag: goSelect(goIdent("left"), kindField), Body: &ast.BlockStmt{List: payloads}},
				&ast.ReturnStmt{Results: []ast.Expr{goIdent("true")}},
			}))
		}
		return declarations
	case "function":
		g.locals, g.localTypes = make(map[string]string), make(map[string]*node)
		parameters := make([]*ast.Field, 0, len(value.cold().Parameters))
		body := make([]ast.Stmt, 0, len(value.cold().Body)+len(value.cold().Parameters))
		inputs := make([]ast.Expr, 0, len(value.cold().Parameters))
		for _, parameter := range value.cold().Parameters {
			name := casedName(parameter.Name, false)
			g.locals[parameter.Name], g.localTypes[parameter.Name] = name, parameter.Type
			parameters = append(parameters, &ast.Field{Names: []*ast.Ident{goIdent(name)}, Type: g.goType(parameter.Type)})
			inputs = append(inputs, goIdent(name))
		}
		// The language runtime implements each kernel natively and only reads its inputs.
		if value.cold().Kernel {
			g.locals, g.localTypes = nil, nil
			native := "Kernel" + casedName(value.cold().Name, true)
			return []ast.Decl{goFunction(g.name(value.cold().Name), parameters, g.goType(value.cold().ReturnType), []ast.Stmt{&ast.ReturnStmt{Results: []ast.Expr{goCall(native, inputs...)}}})}
		}
		for _, parameter := range value.cold().Parameters {
			if value.cold().Visibility == "crate" {
				continue
			}
			if isBytes(parameter.Type) {
				continue
			}
			if value.cold().Visibility != "public" && parameter.Type.Kind == "reference" && g.types[path(parameter.Type.cold().Inner)] {
				continue
			}
			name := g.locals[parameter.Name]
			checked := g.goDetach(goIdent(name), parameter.Type)
			if _, same := checked.(*ast.Ident); !same {
				body = append(body, goAssign(goIdent(name), checked, token.ASSIGN))
			}
		}
		body = append(body, g.goStatements(value.cold().Body)...)
		g.locals, g.localTypes = nil, nil
		return []ast.Decl{goFunction(g.name(value.cold().Name), parameters, g.goType(value.cold().ReturnType), body)}
	default:
		reject("unknown item kind " + value.Kind)
		return nil
	}
}
