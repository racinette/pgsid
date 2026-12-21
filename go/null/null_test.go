package null

import (
	"encoding/json"
	"testing"
)

func TestPointerAndNullAreInverse(t *testing.T) {
	if got := NullFromPtr[int32](nil); got != (Null[int32]{}) {
		t.Fatalf("a nil pointer: %#v", got)
	}
	if got := (Null[int32]{}).Ptr(); got != nil {
		t.Fatalf("NULL: %v", *got)
	}
	// A NULL that still holds a value is NULL.
	if got := (Null[int32]{V: 7}).Ptr(); got != nil {
		t.Fatalf("an invalid value: %v", *got)
	}
	seven := int32(7)
	value := NullFromPtr(&seven)
	if value != (Null[int32]{V: 7, Valid: true}) {
		t.Fatalf("a pointer to 7: %#v", value)
	}
	pointer := value.Ptr()
	if pointer == nil || *pointer != 7 || NullFromPtr(pointer) != value {
		t.Fatalf("7: %v", pointer)
	}
	// Each side holds a copy: neither the pointer given nor the one returned reaches the value.
	seven = 8
	*pointer = 9
	if value.V != 7 || *value.Ptr() != 7 {
		t.Fatalf("the value changed: %#v", value)
	}
	// The zero value of a type is a value, not NULL.
	zero := ""
	if got := NullFromPtr(&zero); !got.Valid || got.Ptr() == nil || *got.Ptr() != "" {
		t.Fatalf("an empty string: %#v", got)
	}
}

func TestNullThroughJSON(t *testing.T) {
	for _, item := range []struct {
		value Null[string]
		text  string
	}{
		{Null[string]{}, `null`},
		{Null[string]{V: "a", Valid: true}, `"a"`},
		{Null[string]{V: "", Valid: true}, `""`},
	} {
		data, err := json.Marshal(item.value)
		if err != nil || string(data) != item.text {
			t.Fatalf("%#v marshals as %s, %v", item.value, data, err)
		}
		read := Null[string]{V: "stale", Valid: true}
		if err := json.Unmarshal(data, &read); err != nil || read != item.value {
			t.Fatalf("%s reads as %#v, %v", item.text, read, err)
		}
	}
	// A field of a struct, and an element of a slice, keep NULL apart from a value.
	type row struct {
		Name  Null[string]  `json:"name"`
		Sizes []Null[int32] `json:"sizes"`
	}
	given := row{Sizes: []Null[int32]{{V: 1, Valid: true}, {}}}
	data, err := json.Marshal(given)
	if err != nil || string(data) != `{"name":null,"sizes":[1,null]}` {
		t.Fatalf("%s, %v", data, err)
	}
	var read row
	if err := json.Unmarshal(data, &read); err != nil || read.Name.Valid || len(read.Sizes) != 2 || read.Sizes[0] != given.Sizes[0] || read.Sizes[1].Valid {
		t.Fatalf("%#v, %v", read, err)
	}
	if err := json.Unmarshal([]byte(`"text"`), new(Null[int32])); err == nil {
		t.Fatal("a string read as an integer")
	}
}
