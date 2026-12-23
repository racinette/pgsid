package pgsidpgx

import (
	"context"
	"fmt"
	"sort"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

// The types a registration reaches, each with the types it needs registered before it: an array
// its element, a domain its base type, a range its subtype, a multirange its range, and a
// composite its fields' types. It starts from the named types and their array types.
const registeredTypesSQL = `WITH RECURSIVE
named AS (
  SELECT to_regtype(name)::oid AS oid FROM unnest($1::text[]) AS name
),
needs AS (
  SELECT e.typarray AS oid, e.oid AS need FROM pg_catalog.pg_type AS e WHERE e.typarray <> 0
  UNION ALL
  SELECT d.oid, d.typbasetype FROM pg_catalog.pg_type AS d WHERE d.typtype = 'd'
  UNION ALL
  SELECT r.rngtypid, r.rngsubtype FROM pg_catalog.pg_range AS r
  UNION ALL
  SELECT r.rngmultitypid, r.rngtypid FROM pg_catalog.pg_range AS r
  UNION ALL
  SELECT c.oid, a.atttypid
  FROM pg_catalog.pg_type AS c
  JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.typrelid
  WHERE c.typtype = 'c' AND a.attnum > 0 AND NOT a.attisdropped
),
start AS (
  SELECT oid FROM named WHERE oid IS NOT NULL
  UNION
  SELECT t.typarray FROM pg_catalog.pg_type AS t JOIN named ON named.oid = t.oid
  WHERE t.typarray <> 0
),
reached(oid) AS (
  SELECT oid FROM start
  UNION
  SELECT needs.need FROM needs JOIN reached ON reached.oid = needs.oid
)
SELECT t.oid, n.nspname, t.typname, t.typtype::text,
  t.typtype = 'b' AND NOT EXISTS (SELECT FROM needs WHERE needs.oid = t.oid),
  ARRAY(SELECT DISTINCT needs.need FROM needs WHERE needs.oid = t.oid),
  ARRAY(
    SELECT a.attname::text FROM pg_catalog.pg_attribute AS a
    WHERE t.typtype = 'c' AND a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY a.attnum
  ),
  ARRAY(
    SELECT a.atttypid FROM pg_catalog.pg_attribute AS a
    WHERE t.typtype = 'c' AND a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY a.attnum
  )
FROM reached
JOIN pg_catalog.pg_type AS t ON t.oid = reached.oid
JOIN pg_catalog.pg_namespace AS n ON n.oid = t.typnamespace`

type reachedType struct {
	schema, name, kind string
	needs, fieldTypes  []uint32
	fields             []string
}

// registerTypesInOrder registers the named types and those they reach, each after every type it
// needs, as a codec is made from those of the types it holds. Types without an order between them
// register by name, so the order is the same every time. pgx's own loading of types is not used:
// it takes each scalar type the catalog gives an element, such as point and name, for an array.
func registerTypesInOrder(ctx context.Context, conn *pgx.Conn, names []string) error {
	rows, err := conn.Query(ctx, registeredTypesSQL, names)
	if err != nil {
		return err
	}
	reached := map[uint32]reachedType{}
	for rows.Next() {
		var oid uint32
		var scalar bool
		var item reachedType
		if err := rows.Scan(&oid, &item.schema, &item.name, &item.kind, &scalar, &item.needs, &item.fields, &item.fieldTypes); err != nil {
			rows.Close()
			return err
		}
		// pgx registers a scalar base type itself, or not at all.
		if _, known := conn.TypeMap().TypeForOID(oid); known || scalar {
			continue
		}
		reached[oid] = item
	}
	if err := rows.Err(); err != nil {
		return err
	}
	waiting := map[uint32]int{}
	needed := map[uint32][]uint32{}
	for oid, item := range reached {
		for _, need := range item.needs {
			if _, ok := reached[need]; ok && need != oid {
				waiting[oid]++
				needed[need] = append(needed[need], oid)
			}
		}
	}
	byName := func(oids []uint32) {
		sort.Slice(oids, func(i, j int) bool {
			a, b := reached[oids[i]], reached[oids[j]]
			return a.schema+"."+a.name < b.schema+"."+b.name
		})
	}
	var ready, order []uint32
	for oid := range reached {
		if waiting[oid] == 0 {
			ready = append(ready, oid)
		}
	}
	for len(ready) > 0 {
		byName(ready)
		oid := ready[0]
		ready = ready[1:]
		order = append(order, oid)
		for _, dependent := range needed[oid] {
			waiting[dependent]--
			if waiting[dependent] == 0 {
				ready = append(ready, dependent)
			}
		}
	}
	// A type left waiting needs one it reaches itself; making its codec reports which.
	if len(order) < len(reached) {
		var left []uint32
		for oid := range reached {
			if waiting[oid] > 0 {
				left = append(left, oid)
			}
		}
		byName(left)
		order = append(order, left...)
	}
	for _, oid := range order {
		item := reached[oid]
		codec, err := reachedCodec(conn.TypeMap(), item)
		if err != nil {
			return err
		}
		conn.TypeMap().RegisterTypes([]*pgtype.Type{
			{Name: item.schema + "." + item.name, OID: oid, Codec: codec},
			{Name: item.name, OID: oid, Codec: codec},
		})
	}
	return nil
}

func reachedCodec(m *pgtype.Map, item reachedType) (pgtype.Codec, error) {
	registered := func(oid uint32) (*pgtype.Type, error) {
		if known, ok := m.TypeForOID(oid); ok {
			return known, nil
		}
		return nil, fmt.Errorf("the type of OID %d, which %s.%s needs, is not registered", oid, item.schema, item.name)
	}
	switch item.kind {
	case "e":
		return &pgtype.EnumCodec{}, nil
	case "c":
		fields := make([]pgtype.CompositeCodecField, len(item.fields))
		for index, name := range item.fields {
			held, err := registered(item.fieldTypes[index])
			if err != nil {
				return nil, err
			}
			fields[index] = pgtype.CompositeCodecField{Name: name, Type: held}
		}
		return &pgtype.CompositeCodec{Fields: fields}, nil
	}
	if len(item.needs) == 1 {
		held, err := registered(item.needs[0])
		if err != nil {
			return nil, err
		}
		switch item.kind {
		case "b":
			return &pgtype.ArrayCodec{ElementType: held}, nil
		case "d":
			return held.Codec, nil
		case "r":
			return &pgtype.RangeCodec{ElementType: held}, nil
		case "m":
			return &pgtype.MultirangeCodec{ElementType: held}, nil
		}
	}
	return nil, fmt.Errorf("the type %s.%s is of a kind no codec reads", item.schema, item.name)
}
