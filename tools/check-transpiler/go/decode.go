package transpiler

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strconv"
	"unicode/utf16"
	"unicode/utf8"
)

// The syntax tree is decoded by hand: encoding/json reads it through reflection, which costs more
// than translating it. The tree reads as encoding/json would read it into the same types with
// unknown fields disallowed: an absent or null field leaves its zero value, an empty array is an
// empty slice rather than none, a field of NodeDetail allocates it, and any other shape is an error.
type decodeError string

type treeDecoder struct {
	data []byte
	at   int
}

func (d *treeDecoder) fail(format string, arguments ...any) {
	panic(decodeError(fmt.Sprintf("syntax tree JSON at offset %d: ", d.at) + fmt.Sprintf(format, arguments...)))
}

func (d *treeDecoder) space() {
	for d.at < len(d.data) {
		switch d.data[d.at] {
		case ' ', '\t', '\n', '\r':
			d.at++
		default:
			return
		}
	}
}

func (d *treeDecoder) peek() byte {
	d.space()
	if d.at >= len(d.data) {
		d.fail("unexpected end")
	}
	return d.data[d.at]
}

func (d *treeDecoder) expect(c byte) {
	if d.peek() != c {
		d.fail("expected %q, found %q", c, d.data[d.at])
	}
	d.at++
}

// null consumes a null and reports whether there was one.
func (d *treeDecoder) null() bool {
	if d.peek() != 'n' {
		return false
	}
	if !bytes.HasPrefix(d.data[d.at:], []byte("null")) {
		d.fail("invalid literal")
	}
	d.at += 4
	return true
}

// object reads the members of an object, or nothing for null.
func (d *treeDecoder) object(member func(key string)) {
	if d.null() {
		return
	}
	d.expect('{')
	if d.peek() == '}' {
		d.at++
		return
	}
	for {
		key := d.text()
		d.expect(':')
		member(key)
		switch d.peek() {
		case ',':
			d.at++
		case '}':
			d.at++
			return
		default:
			d.fail("expected ',' or '}'")
		}
	}
}

// array reads the elements of an array and reports whether there was one rather than null.
func (d *treeDecoder) array(element func()) bool {
	if d.null() {
		return false
	}
	d.expect('[')
	if d.peek() == ']' {
		d.at++
		return true
	}
	for {
		element()
		switch d.peek() {
		case ',':
			d.at++
		case ']':
			d.at++
			return true
		default:
			d.fail("expected ',' or ']'")
		}
	}
}

func (d *treeDecoder) boolean(target *bool) {
	if d.null() {
		return
	}
	rest := d.data[d.at:]
	switch {
	case bytes.HasPrefix(rest, []byte("true")):
		*target = true
		d.at += 4
	case bytes.HasPrefix(rest, []byte("false")):
		*target = false
		d.at += 5
	default:
		d.fail("expected a boolean")
	}
}

func (d *treeDecoder) integer(target *int) {
	if d.null() {
		return
	}
	start := d.at
	for d.at < len(d.data) && (d.data[d.at] == '-' || d.data[d.at] >= '0' && d.data[d.at] <= '9') {
		d.at++
	}
	value, err := strconv.Atoi(string(d.data[start:d.at]))
	if err != nil {
		d.fail("expected an integer")
	}
	*target = value
}

func (d *treeDecoder) str(target *string) {
	if d.null() {
		return
	}
	*target = d.text()
}

func (d *treeDecoder) strings(target *[]string) {
	var values []string
	if d.array(func() {
		var value string
		d.str(&value)
		values = append(values, value)
	}) {
		if values == nil {
			values = []string{}
		}
		*target = values
	}
}

// text reads a string as encoding/json unquotes it: escapes decoded, a lone surrogate and invalid
// UTF-8 each read as U+FFFD, a control character refused.
func (d *treeDecoder) text() string {
	d.expect('"')
	start := d.at
	for d.at < len(d.data) {
		c := d.data[d.at]
		if c == '"' {
			d.at++
			return string(d.data[start : d.at-1])
		}
		if c == '\\' || c < ' ' || c >= utf8.RuneSelf {
			break
		}
		d.at++
	}
	var out []byte
	out = append(out, d.data[start:d.at]...)
	for {
		if d.at >= len(d.data) {
			d.fail("unterminated string")
		}
		c := d.data[d.at]
		switch {
		case c == '"':
			d.at++
			return string(out)
		case c < ' ':
			d.fail("control character in string")
		case c == '\\':
			if d.at+1 >= len(d.data) {
				d.fail("unterminated escape")
			}
			escape := d.data[d.at+1]
			d.at += 2
			switch escape {
			case '"', '\\', '/':
				out = append(out, escape)
			case 'b':
				out = append(out, '\b')
			case 'f':
				out = append(out, '\f')
			case 'n':
				out = append(out, '\n')
			case 'r':
				out = append(out, '\r')
			case 't':
				out = append(out, '\t')
			case 'u':
				r := d.hex()
				if utf16.IsSurrogate(r) {
					second := rune(-1)
					if d.at+1 < len(d.data) && d.data[d.at] == '\\' && d.data[d.at+1] == 'u' {
						saved := d.at
						d.at += 2
						second = d.hex()
						if combined := utf16.DecodeRune(r, second); combined != utf8.RuneError {
							out = utf8.AppendRune(out, combined)
							continue
						}
						d.at = saved
					}
					r = utf8.RuneError
				}
				out = utf8.AppendRune(out, r)
			default:
				d.fail("invalid escape")
			}
		case c < utf8.RuneSelf:
			out = append(out, c)
			d.at++
		default:
			r, size := utf8.DecodeRune(d.data[d.at:])
			d.at += size
			out = utf8.AppendRune(out, r)
		}
	}
}

func (d *treeDecoder) hex() rune {
	if d.at+4 > len(d.data) {
		d.fail("short unicode escape")
	}
	value, err := strconv.ParseUint(string(d.data[d.at:d.at+4]), 16, 32)
	if err != nil {
		d.fail("invalid unicode escape")
	}
	d.at += 4
	return rune(value)
}

// value skips one JSON value and returns its text.
func (d *treeDecoder) value() []byte {
	d.space()
	start := d.at
	switch d.peek() {
	case '{':
		d.object(func(string) { d.value() })
	case '[':
		d.array(func() { d.value() })
	case '"':
		d.text()
	default:
		for d.at < len(d.data) && bytes.IndexByte([]byte(",}] \t\n\r"), d.data[d.at]) < 0 {
			d.at++
		}
		if d.at == start {
			d.fail("expected a value")
		}
	}
	return d.data[start:d.at]
}

func (d *treeDecoder) unknown(key string) {
	d.fail("unknown field %q", key)
}

func (d *treeDecoder) node() *node {
	if d.null() {
		return nil
	}
	n := &node{}
	detail := func() *NodeDetail {
		if n.NodeDetail == nil {
			n.NodeDetail = &NodeDetail{}
		}
		return n.NodeDetail
	}
	d.object(func(key string) {
		switch key {
		case "kind":
			d.str(&n.Kind)
		case "type":
			n.Type = d.node()
		case "value":
			n.Value = d.node()
		case "digits":
			d.str(&n.Digits)
		case "state":
			d.boolean(&n.Boolean)
		case "left":
			n.Left = d.node()
		case "right":
			n.Right = d.node()
		case "receiver":
			n.Receiver = d.node()
		case "callee":
			n.Callee = d.node()
		case "initializer":
			n.Initializer = d.node()
		case "arguments":
			d.nodes(&n.Arguments)
		case "segments":
			d.strings(&n.Segments)
		case "method":
			d.str(&n.Method)
		case "semicolon":
			d.boolean(&n.Semicolon)
		case "binding":
			d.object(func(key string) {
				switch key {
				case "name":
					d.str(&n.Binding.Name)
				case "mutable":
					d.boolean(&n.Binding.Mutable)
				default:
					d.unknown(key)
				}
			})
		default:
			d.detail(detail(), key)
		}
	})
	return n
}

func (d *treeDecoder) nodes(target *[]*node) {
	var values []*node
	if d.array(func() { values = append(values, d.node()) }) {
		if values == nil {
			values = []*node{}
		}
		*target = values
	}
}

func (d *treeDecoder) detail(n *NodeDetail, key string) {
	switch key {
	case "module":
		d.str(&n.Module)
	case "sourceFile":
		d.str(&n.SourceFile)
	case "name":
		d.str(&n.Name)
	case "visibility":
		d.str(&n.Visibility)
	case "kernel":
		d.boolean(&n.Kernel)
	case "derives":
		d.strings(&n.Derives)
	case "returnType":
		n.ReturnType = d.node()
	case "targetType":
		n.TargetType = d.node()
	case "inner":
		n.Inner = d.node()
	case "fallback":
		n.Fallback = d.node()
	case "integerType":
		d.str(&n.IntegerType)
	case "scalar":
		d.str(&n.Scalar)
	case "text":
		d.str(&n.Text)
	case "base":
		n.Base = d.node()
	case "index":
		n.Index = d.node()
	case "condition":
		n.Condition = d.node()
	case "source":
		n.Source = d.node()
	case "enumName":
		d.str(&n.EnumName)
	case "variant":
		d.str(&n.Variant)
	case "payloadBinding":
		if !d.null() {
			value := d.text()
			n.PayloadBinding = &value
		} else {
			n.PayloadBinding = nil
		}
	case "payload":
		n.Payload = d.node()
	case "typeArguments":
		d.nodes(&n.TypeArguments)
	case "fields":
		var fields []field
		if d.array(func() {
			var item field
			d.object(func(key string) {
				switch key {
				case "name":
					d.str(&item.Name)
				case "visibility":
					d.str(&item.Visibility)
				case "type":
					item.Type = d.node()
				case "value":
					item.Value = d.node()
				default:
					d.unknown(key)
				}
			})
			fields = append(fields, item)
		}) {
			if fields == nil {
				fields = []field{}
			}
			n.Fields = fields
		}
	case "variants":
		var variants []variant
		if d.array(func() {
			var item variant
			d.object(func(key string) {
				switch key {
				case "name":
					d.str(&item.Name)
				case "payload":
					item.Payload = d.node()
				default:
					d.unknown(key)
				}
			})
			variants = append(variants, item)
		}) {
			if variants == nil {
				variants = []variant{}
			}
			n.Variants = variants
		}
	case "parameters":
		var parameters []parameter
		if d.array(func() {
			var item parameter
			d.object(func(key string) {
				switch key {
				case "name":
					d.str(&item.Name)
				case "mutable":
					d.boolean(&item.Mutable)
				case "type":
					item.Type = d.node()
				default:
					d.unknown(key)
				}
			})
			parameters = append(parameters, item)
		}) {
			if parameters == nil {
				parameters = []parameter{}
			}
			n.Parameters = parameters
		}
	case "body":
		d.nodes(&n.Body)
	case "elseBody":
		d.nodes(&n.ElseBody)
	case "elements":
		d.nodes(&n.Elements)
	case "path":
		d.strings(&n.Path)
	case "operator":
		d.str(&n.Operator)
	case "operation":
		d.str(&n.Operation)
	case "member":
		d.str(&n.Member)
	case "mutable":
		d.boolean(&n.Mutable)
	default:
		d.unknown(key)
	}
}

func (d *treeDecoder) document() *document {
	if d.null() {
		return nil
	}
	document := &document{}
	d.object(func(key string) {
		switch key {
		case "schemaVersion":
			d.integer(&document.SchemaVersion)
		case "items":
			d.nodes(&document.Items)
		case "modules":
			var modules []sourceModule
			if d.array(func() {
				var module sourceModule
				d.object(func(key string) {
					switch key {
					case "name":
						d.str(&module.Name)
					case "dependencies":
						d.strings(&module.Dependencies)
					default:
						d.unknown(key)
					}
				})
				modules = append(modules, module)
			}) {
				if modules == nil {
					modules = []sourceModule{}
				}
				document.Modules = modules
			}
		default:
			d.unknown(key)
		}
	})
	return document
}

// decodeConfigured reads the first JSON value of the input as a configured translation: the tree
// by hand, the small options through encoding/json.
func decodeConfigured(input []byte) (configured configuredInput, err error) {
	defer func() {
		if value := recover(); value != nil {
			if failure, ok := value.(decodeError); ok {
				err = fmt.Errorf("%s", string(failure))
				return
			}
			panic(value)
		}
	}()
	d := &treeDecoder{data: input}
	d.object(func(key string) {
		switch key {
		case "ast":
			configured.AST = d.document()
		case "options":
			options := json.NewDecoder(bytes.NewReader(d.value()))
			options.DisallowUnknownFields()
			if err := options.Decode(&configured.Options); err != nil {
				d.fail("options: %v", err)
			}
		default:
			d.unknown(key)
		}
	})
	return configured, nil
}
