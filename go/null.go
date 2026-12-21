package pgsid

import pgsidnull "github.com/racinette/pgsid/go/null"

// The wrappers live in a package without the driver, which JSON Schema types use on their own;
// these names are the same types.
type Null[T any] = pgsidnull.Null[T]
type Undefined[T any] = pgsidnull.Undefined[T]
type NullOrUndefined[T any] = pgsidnull.NullOrUndefined[T]

// NullFromPtr is the value a pointer holds: NULL for nil, else a copy of what it points to.
func NullFromPtr[T any](pointer *T) Null[T] { return pgsidnull.NullFromPtr(pointer) }
