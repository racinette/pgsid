package pgsid

// TextArgument is a value of one of the text types: Text, Varchar, Bpchar or Name. What a function
// of text reads of its arguments beside their strings is their one encoding, and the collation
// PostgreSQL would derive for the call. A NULL carries neither, so a caller gives the values
// present; of none, there is nothing to settle.
type TextArgument interface {
	String() string
	Encoding() ServerEncoding
	Collation() Collation
	isTextArgument()
}

// ArgumentEncoding is the encoding of a call's values, and false where it has none. It panics where
// they have two: values of two servers are no arguments of one call. It is for generated code.
func ArgumentEncoding(function string, values ...TextArgument) (ServerEncoding, bool) {
	if len(values) == 0 {
		return 0, false
	}
	first := values[0].Encoding()
	for _, value := range values {
		if !value.Encoding().Valid() {
			panic(UnansweredError{Function: function, Reason: "An argument is a text value no constructor made."})
		}
		if value.Encoding() != first {
			panic(UnansweredError{Function: function, Reason: "Its arguments are text of two encodings, " + first.String() + " and " + value.Encoding().String() + "."})
		}
	}
	return first, true
}

// ArgumentCollation is the collation of a call that reads it, as PostgreSQL derives it from
// columns, and false where the call has no value: the database's default gives way to another. It
// panics where two others conflict, with the *SQLError the function raises, which names what the
// function reads the collation for, such as "string comparison". It is for generated code.
func ArgumentCollation(purpose string, values ...TextArgument) (Collation, bool) {
	collations := make([]Collation, len(values))
	for index, value := range values {
		collations[index] = value.Collation()
	}
	return derivedCollation(purpose, collations...), len(values) > 0
}

func derivedCollation(purpose string, collations ...Collation) (derived Collation) {
	for index, given := range collations {
		switch {
		case index == 0 || derived.IsDefault() && !given.IsDefault():
			derived = given
		case !given.IsDefault() && given.Name() != derived.Name():
			panic(NewSQLError("42P22", "could not determine which collation to use for "+purpose))
		}
	}
	return derived
}

// CollationOrder is the order a function reads. It panics where the collation lacks it, naming it.
// It is for generated code, as are CollationCharacterType and CollationRegexCharacterProfile.
func CollationOrder(function string, collation Collation) DefaultCollation {
	order := collation.parts.Order
	order.Valid = order.Valid && collation.ordered()
	return collationPart(function, collation, order, "order", "defaultCollation")
}

// ordered is whether the collation's order is the one implemented here, that of the characters' code
// points.
func (c Collation) ordered() bool {
	return DefaultOrderCodepointArgument(Settings{DefaultCollation: c.parts.Order, RegexCharacterProfile: c.parts.RegexCharacterProfile})
}

// CollationCharacterType is the character type a function reads.
func CollationCharacterType(function string, collation Collation) DefaultCtype {
	return collationPart(function, collation, collation.parts.CharacterType, "character type", "defaultCtype")
}

// CollationRegexCharacterProfile is the character profile a function reads.
func CollationRegexCharacterProfile(function string, collation Collation) RegexCharacterProfile {
	return collationPart(function, collation, collation.parts.RegexCharacterProfile, "regex character profile", "regexCharacterProfile")
}

func collationPart[T interface{ Valid() bool }](function string, collation Collation, value Null[T], part, setting string) T {
	if value.Valid && value.V.Valid() {
		return value.V
	}
	if collation.IsDefault() {
		panic(UnansweredError{Function: function, Reason: "The " + part + " of the database's default collation is not known.", Settings: []string{setting}})
	}
	panic(UnansweredError{Function: function, Reason: "The collation's " + part + " is not implemented.", Collation: collation.Name(), CollationPart: part})
}

// within is the collation as a value has it: the database's default takes from the settings the
// parts it lacks and they have, and any other with an order the library's profile, which that may turn on.
func (c Collation) within(settings Settings) Collation {
	if c.parts.Default {
		c.parts.Order = partOrSetting(c.parts.Order, settings.DefaultCollation)
		c.parts.CharacterType = partOrSetting(c.parts.CharacterType, settings.DefaultCtype)
	}
	if c.parts.Default || c.parts.Order.Valid {
		c.parts.RegexCharacterProfile = partOrSetting(c.parts.RegexCharacterProfile, settings.RegexCharacterProfile)
	}
	return c
}

// partOrSetting is the part, or where it is absent the setting, absent where that holds no value it
// can have.
func partOrSetting[T interface{ Valid() bool }](part, setting Null[T]) Null[T] {
	if part.Valid {
		return part
	}
	if setting.Valid && setting.V.Valid() {
		return setting
	}
	return Null[T]{}
}
