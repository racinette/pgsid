package pgsid

import pgsidnull "example.com/pgsid-fixture/generated/go/schema/pgsid/null"

type Null[T any] = pgsidnull.Null[T]
type Undefined[T any] = pgsidnull.Undefined[T]
type NullOrUndefined[T any] = pgsidnull.NullOrUndefined[T]
