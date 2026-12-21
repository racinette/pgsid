// Package googleuuid converts between pgsid's uuid and github.com/google/uuid's. It is a module of
// its own, so that a program which does not use google/uuid does not require it. Both types hold
// the same sixteen bytes, so neither conversion can fail.
package googleuuid

import (
	"github.com/google/uuid"
	pgsid "github.com/racinette/pgsid/go"
)

// FromGoogle is the pgsid uuid of the same sixteen bytes.
func FromGoogle(value uuid.UUID) pgsid.UUID {
	return pgsid.MustUUIDFromBytes(value[:])
}

// ToGoogle is the google/uuid uuid of the same sixteen bytes.
func ToGoogle(value pgsid.UUID) uuid.UUID {
	return uuid.UUID(value.Bytes())
}
