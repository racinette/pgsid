package pgsidpgx

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"sync"

	"github.com/dlclark/regexp2"
	"github.com/santhosh-tekuri/jsonschema/v6"
)

type QueryValidationError struct {
	Query  string
	Column string
	Err    error
}

func (e *QueryValidationError) Error() string {
	return fmt.Sprintf("invalid %s.%s: %v", e.Query, e.Column, e.Err)
}
func (e *QueryValidationError) Unwrap() error { return e.Err }

type compiledValidation struct {
	once   sync.Once
	schema *jsonschema.Schema
	err    error
}

type schemaRegistry struct {
	resources string
	once      sync.Once
	compiler  *jsonschema.Compiler
	err       error
	mutex     sync.Mutex
	compiled  sync.Map
}

func newSchemaRegistry(resources string) *schemaRegistry {
	return &schemaRegistry{resources: resources}
}

var validationSchemas = newSchemaRegistry(schemaResources)

func ValidateJSON(data []byte, contract string) error {
	schema, err := compiledJSONSchema(contract)
	if err != nil {
		return err
	}
	document, err := jsonschema.UnmarshalJSON(bytes.NewReader(data))
	if err != nil {
		return err
	}
	return schema.Validate(document)
}

func ValidateValue(value any, contract string) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return ValidateJSON(data, contract)
}

// SchemaKey tells a contract of this package's schemas from every other, compared with ==.
func SchemaKey(contract string) any { return schemaKey{validationSchemas, contract} }

type schemaKey struct {
	registry *schemaRegistry
	contract string
}

type ecmaRegexp regexp2.Regexp

func (re *ecmaRegexp) MatchString(value string) bool {
	matched, err := (*regexp2.Regexp)(re).MatchString(value)
	return err == nil && matched
}
func (re *ecmaRegexp) String() string { return (*regexp2.Regexp)(re).String() }
func compileECMA(pattern string) (jsonschema.Regexp, error) {
	re, err := regexp2.Compile(pattern, regexp2.ECMAScript)
	return (*ecmaRegexp)(re), err
}

func compiledJSONSchema(contract string) (*jsonschema.Schema, error) {
	return validationSchemas.compile(contract)
}

func (r *schemaRegistry) compile(contract string) (*jsonschema.Schema, error) {
	entry, _ := r.compiled.LoadOrStore(contract, &compiledValidation{})
	cached := entry.(*compiledValidation)
	cached.once.Do(func() {
		r.once.Do(func() {
			var resources map[string]json.RawMessage
			if r.err = json.Unmarshal([]byte(r.resources), &resources); r.err != nil {
				return
			}
			r.compiler = jsonschema.NewCompiler()
			r.compiler.UseLoader(jsonschema.SchemeURLLoader{})
			r.compiler.UseRegexpEngine(compileECMA)
			urls := make([]string, 0, len(resources))
			for url := range resources {
				urls = append(urls, url)
			}
			sort.Strings(urls)
			for _, url := range urls {
				document, err := jsonschema.UnmarshalJSON(bytes.NewReader(resources[url]))
				if err != nil {
					r.err = err
					return
				}
				if r.err = r.compiler.AddResource(url, document); r.err != nil {
					return
				}
			}
		})
		if r.err != nil {
			cached.err = r.err
			return
		}
		r.mutex.Lock()
		defer r.mutex.Unlock()
		url := contract
		if strings.HasPrefix(contract, "{") || contract == "true" || contract == "false" {
			document, err := jsonschema.UnmarshalJSON(strings.NewReader(contract))
			if err != nil {
				cached.err = err
				return
			}
			url = fmt.Sprintf("pgsid:///validation/%x.json", sha256.Sum256([]byte(contract)))
			if cached.err = r.compiler.AddResource(url, document); cached.err != nil {
				return
			}
		}
		cached.schema, cached.err = r.compiler.Compile(url)
	})
	return cached.schema, cached.err
}
