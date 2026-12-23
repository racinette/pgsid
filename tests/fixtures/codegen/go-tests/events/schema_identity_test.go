package events

import (
	"errors"
	"example.com/pgsid-fixture/generated/go/schema/jsonschemas"
	"example.com/pgsid-fixture/generated/go/schema/public"
	pgsid "github.com/racinette/pgsid/go"
	"reflect"
	"testing"
)

func TestNamedSchemaIdentity(t *testing.T) {
	settings := pgsid.Settings{ServerEncoding: pgsid.Null[pgsid.ServerEncoding]{V: pgsid.ServerEncodingUTF8, Valid: true}}
	payload, err := pgsid.NewJSONB(settings, jsonschemas.EventPayload{Flags: []string{"ok"}})
	if err != nil {
		t.Fatal(err)
	}
	actor, err := pgsid.NewJSONB(settings, jsonschemas.EventPayloadActor{Id: 7})
	if err != nil {
		t.Fatal(err)
	}
	table := public.Events{Payload: payload}
	one := GetEventRow{Payload: table.Payload, Actor: pgsid.NullFromPtr(&actor)}
	// A member read out of the document has the type of the document's own field.
	document := decoded(t, one.Payload)
	document.Actor = decoded(t, one.Actor.V)
	if one.Payload, err = pgsid.NewJSONB(settings, document); err != nil {
		t.Fatal(err)
	}
	many := ListEventsRow{Payload: one.Payload}
	updated := UpdateEventRow{Payload: many.Payload}
	table.Payload = updated.Payload
	want := reflect.TypeOf(pgsid.JSONB[jsonschemas.EventPayload]{})
	for _, value := range []any{one.Payload, many.Payload, updated.Payload} {
		if reflect.TypeOf(value) != want {
			t.Fatalf("schema identity lost: %T", value)
		}
	}
	if decoded(t, table.Payload).Actor.Id != 7 {
		t.Fatalf("document read as %s", table.Payload.String())
	}
}

func TestCheckCandidateDistinguishesUnknownAndNull(t *testing.T) {
	// The zero value of an input is an omitted one, which only the database decides.
	missing, err := public.EvaluatePublicEventIdDomainChecks(pgsid.Settings{}, public.PublicEventIdCheckInput{})
	if err != nil {
		t.Fatal(err)
	}
	value, failure := missing[0].Result()
	var database *pgsid.UndecidedDatabase
	if value.Valid || !errors.As(failure, &database) {
		t.Fatalf("missing column must remain undecided by the database: %v %v", value, failure)
	}
	if database.Reason() != "The check reads the omitted input value." || len(database.Waits()) != 0 {
		t.Fatalf("missing column gave %q waiting on %v", database.Reason(), database.Waits())
	}
	explicit, err := public.EvaluatePublicEventIdDomainChecks(pgsid.Settings{}, public.PublicEventIdCheckInput{
		Value: pgsid.NullCheckValue[public.EventId](),
	})
	if err != nil {
		t.Fatal(err)
	}
	if explicit[0].Owner() != "public.event_id" || explicit[0].Constraint() != "event_id_check" {
		t.Fatalf("check named %s.%s", explicit[0].Owner(), explicit[0].Constraint())
	}
	null, failure := explicit[0].Result()
	if failure != nil || null.Valid {
		t.Fatalf("explicit SQL NULL must evaluate to known NULL: %+v %v", null, failure)
	}
	// A decided check's failure is an untyped nil, so it compares equal to nil as an error too.
	var asError error = failure
	if asError != nil {
		t.Fatalf("a decided check's failure is not nil: %#v", asError)
	}
}
