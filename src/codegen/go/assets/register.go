package pgsidpgx

import (
	"context"
	"sort"

	"github.com/jackc/pgx/v5"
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
SELECT t.oid, n.nspname || '.' || t.typname,
  t.typtype = 'b' AND NOT EXISTS (SELECT FROM needs WHERE needs.oid = t.oid),
  ARRAY(SELECT DISTINCT needs.need FROM needs WHERE needs.oid = t.oid)
FROM reached
JOIN pg_catalog.pg_type AS t ON t.oid = reached.oid
JOIN pg_catalog.pg_namespace AS n ON n.oid = t.typnamespace`

// registerTypesInOrder loads the named types and those they reach, each after every type it needs,
// as pgx registers a type only from types already registered. Types without an order between them
// load by name, so the order is the same every time.
func registerTypesInOrder(ctx context.Context, conn *pgx.Conn, names []string) error {
	rows, err := conn.Query(ctx, registeredTypesSQL, names)
	if err != nil {
		return err
	}
	type reachedType struct {
		name  string
		needs []uint32
	}
	reached := map[uint32]reachedType{}
	for rows.Next() {
		var oid uint32
		var name string
		var scalar bool
		var needs []uint32
		if err := rows.Scan(&oid, &name, &scalar, &needs); err != nil {
			rows.Close()
			return err
		}
		// pgx registers a scalar base type itself, or not at all.
		if _, known := conn.TypeMap().TypeForOID(oid); known || scalar {
			continue
		}
		reached[oid] = reachedType{name: name, needs: needs}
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
		sort.Slice(oids, func(i, j int) bool { return reached[oids[i]].name < reached[oids[j]].name })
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
	// A type left waiting needs one it reaches itself; pgx reports which it could not register.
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
		types, err := conn.LoadTypes(ctx, []string{reached[oid].name})
		if err != nil {
			return err
		}
		conn.TypeMap().RegisterTypes(types)
	}
	return nil
}
