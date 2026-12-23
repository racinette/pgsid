package pgsid_test

import (
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

func TestTimetzAndItsArrayAreRegistered(t *testing.T) {
	m := pgtype.NewMap()
	pgsid.RegisterCodecs(m)
	pgsid.RegisterCodecs(m)
	early, late := pgsid.MustParseTimetz("09:30:00+05:30:15"), pgsid.MustParseTimetz("24:00:00-08:00")
	sent, err := m.Encode(pgtype.TimetzArrayOID, pgtype.TextFormatCode, []*pgsid.Timetz{&early, nil, &late}, nil)
	if err != nil {
		t.Fatal(err)
	}
	var back []*pgsid.Timetz
	if err := m.Scan(pgtype.TimetzArrayOID, pgtype.TextFormatCode, sent, &back); err != nil {
		t.Fatal(err)
	}
	if len(back) != 3 || *back[0] != early || back[1] != nil || *back[2] != late {
		t.Errorf("%s read back as %v", sent, back)
	}
}

func TestATimetzCodecTheMapHasIsKept(t *testing.T) {
	m := pgtype.NewMap()
	own := &pgtype.Type{Name: "own", OID: pgtype.TimetzOID, Codec: pgtype.TextCodec{}}
	m.RegisterType(own)
	pgsid.RegisterCodecs(m)
	if kept, ok := m.TypeForOID(pgtype.TimetzOID); !ok || kept != own {
		t.Errorf("replaced by %v", kept)
	}
	if _, ok := m.TypeForOID(pgtype.TimetzArrayOID); !ok {
		t.Error("the array is not registered")
	}
}
