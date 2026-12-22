package pgsid

// Collation is a collation as text values carry it: its name, whether it is the database's
// default, whether it is deterministic, and its order, its character type and its regular
// expressions' character profile, each absent where it is not implemented here.
type Collation struct{ parts CollationParts }

// CollationParts is what a collation is made of; a part that is not Valid is one not implemented
// here.
type CollationParts struct {
	Name                  string
	Default               bool
	Deterministic         bool
	Order                 Null[DefaultCollation]
	CharacterType         Null[DefaultCtype]
	RegexCharacterProfile Null[RegexCharacterProfile]
}

// NewCollation refuses a part given a value its type does not have, with a *SettingError.
func NewCollation(parts CollationParts) (Collation, error) {
	refused := ""
	switch {
	case parts.Order.Valid && !parts.Order.V.Valid():
		refused = "DefaultCollation"
	case parts.CharacterType.Valid && !parts.CharacterType.V.Valid():
		refused = "DefaultCtype"
	case parts.RegexCharacterProfile.Valid && !parts.RegexCharacterProfile.V.Valid():
		refused = "RegexCharacterProfile"
	}
	if refused != "" {
		return Collation{}, &SettingError{Setting: refused, Expected: "a value it can have where a collation holds it"}
	}
	return Collation{parts: parts}, nil
}

// MustNewCollation is NewCollation for parts known to be values, and panics on any other.
func MustNewCollation(parts CollationParts) Collation { return mustSetting(NewCollation(parts)) }

// CollationDefault is the database's default, whose parts a value made with it takes from the
// settings.
func CollationDefault() Collation {
	return Collation{parts: CollationParts{Name: "default", Default: true, Deterministic: true}}
}

// CollationC is the collation C.
func CollationC() Collation { return cCollation("C") }

// CollationPOSIX is C under its other name.
func CollationPOSIX() Collation { return cCollation("POSIX") }

func cCollation(name string) Collation {
	// The cases are the ASCII letters', the upper case ones first.
	cases := make([]int32, 0, 156)
	for upper := int32('A'); upper <= 'Z'; upper++ {
		cases = append(cases, upper, upper+32, upper)
	}
	for upper := int32('A'); upper <= 'Z'; upper++ {
		cases = append(cases, upper+32, upper+32, upper)
	}
	return MustNewCollation(CollationParts{
		Name:          name,
		Deterministic: true,
		Order:         Null[DefaultCollation]{V: DefaultCollationC, Valid: true},
		CharacterType: Null[DefaultCtype]{V: DefaultCtypeC, Valid: true},
		RegexCharacterProfile: Null[RegexCharacterProfile]{Valid: true, V: MustNewRegexCharacterProfile([]int32{
			0, 8, 160,
			9, 9, 232,
			10, 13, 168,
			14, 31, 160,
			32, 32, 1128,
			33, 47, 3360,
			48, 57, 13617,
			58, 64, 3360,
			65, 70, 13622,
			71, 90, 9526,
			91, 94, 3360,
			95, 95, 11552,
			96, 96, 3360,
			97, 102, 14130,
			103, 122, 10034,
			123, 126, 3360,
			127, 127, 160,
			128, 159, 128,
			160, 0x10FFFF, 0,
		}, cases)},
	})
}

// Name is the collation's name.
func (c Collation) Name() string { return c.parts.Name }

// IsDefault reports whether the collation is the database's default.
func (c Collation) IsDefault() bool { return c.parts.Default }

// Deterministic reports whether only equal bytes are equal under the collation.
func (c Collation) Deterministic() bool { return c.parts.Deterministic }

// Order is the collation's order, and false where it is not implemented here.
func (c Collation) Order() (DefaultCollation, bool) { return c.parts.Order.V, c.parts.Order.Valid }

// CharacterType is the collation's character type, and false where it is not implemented here.
func (c Collation) CharacterType() (DefaultCtype, bool) {
	return c.parts.CharacterType.V, c.parts.CharacterType.Valid
}

// RegexCharacterProfile is the character profile regular expressions read under the collation,
// and false where it is not implemented here.
func (c Collation) RegexCharacterProfile() (RegexCharacterProfile, bool) {
	return c.parts.RegexCharacterProfile.V, c.parts.RegexCharacterProfile.Valid
}
