package pgsid

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
)

// Oidvector is a PostgreSQL oidvector, the OIDs it lists in order. pgx has no codec for the type,
// so it sends and reads it as text, the OIDs separated by spaces, which oidvectorin reads and
// oidvectorout writes. A nil Oidvector is the empty vector; NULL is a nil pointer to one.
type Oidvector []uint32

// Int2vector is a PostgreSQL int2vector, the smallints it lists in order. pgx has no codec for the
// type, so it sends and reads it as text, the numbers separated by spaces, which int2vectorin reads
// and int2vectorout writes. A nil Int2vector is the empty vector; NULL is a nil pointer to one.
type Int2vector []int16

// String is the vector's text, as the server writes it.
func (v Oidvector) String() string {
	parts := make([]string, len(v))
	for index, item := range v {
		parts[index] = strconv.FormatUint(uint64(item), 10)
	}
	return strings.Join(parts, " ")
}

// String is the vector's text, as the server writes it.
func (v Int2vector) String() string {
	parts := make([]string, len(v))
	for index, item := range v {
		parts[index] = strconv.FormatInt(int64(item), 10)
	}
	return strings.Join(parts, " ")
}

// IsNull is false: a vector is never NULL, even an empty one.
func (v Oidvector) IsNull() bool { return false }

// IsNull is false: a vector is never NULL, even an empty one.
func (v Int2vector) IsNull() bool { return false }

func (v Oidvector) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: v.String(), Valid: true}, nil
}

func (v Int2vector) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: v.String(), Valid: true}, nil
}

func (v *Oidvector) ScanText(value pgtype.Text) error {
	if !value.Valid {
		return fmt.Errorf("cannot scan NULL into pgsid.Oidvector")
	}
	items := Oidvector{}
	for _, field := range strings.Fields(value.String) {
		item, err := strconv.ParseUint(field, 10, 32)
		if err != nil {
			return fmt.Errorf("pgsid: cannot read oidvector %q: %w", value.String, err)
		}
		items = append(items, uint32(item))
	}
	*v = items
	return nil
}

func (v *Int2vector) ScanText(value pgtype.Text) error {
	if !value.Valid {
		return fmt.Errorf("cannot scan NULL into pgsid.Int2vector")
	}
	items := Int2vector{}
	for _, field := range strings.Fields(value.String) {
		item, err := strconv.ParseInt(field, 10, 16)
		if err != nil {
			return fmt.Errorf("pgsid: cannot read int2vector %q: %w", value.String, err)
		}
		items = append(items, int16(item))
	}
	*v = items
	return nil
}
