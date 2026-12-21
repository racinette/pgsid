package googleuuid

import (
	"testing"

	"github.com/google/uuid"
	pgsid "github.com/racinette/pgsid/go"
)

// A uuid converted to the other library's type and back is unchanged, and both write one text.
func TestConversionsRoundTrip(t *testing.T) {
	for _, text := range []string{
		"a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
		"00000000-0000-0000-0000-000000000000",
		"ffffffff-ffff-ffff-ffff-ffffffffffff",
	} {
		value := pgsid.MustParseUUID(text)
		other := ToGoogle(value)
		if other.String() != text || FromGoogle(other) != value {
			t.Fatal(text, other)
		}
		parsed := uuid.MustParse(text)
		if FromGoogle(parsed).String() != text || ToGoogle(FromGoogle(parsed)) != parsed {
			t.Fatal(text, parsed)
		}
	}
	generated := pgsid.NewUUIDV7()
	if version, _ := generated.Version(); ToGoogle(generated).Version() != uuid.Version(version) {
		t.Fatal("version", generated)
	}
}
