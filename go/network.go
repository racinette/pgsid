package pgsid

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"

	checkruntime "github.com/racinette/pgsid/go/checkruntime"
	pg_catalog "github.com/racinette/pgsid/go/pg_catalog"
)

// An address with the length of its network prefix, whose zero value is 0.0.0.0/0. An IPv4 address
// is the first four bytes, with nothing after them, so == is the server's equality.
type networkAddress struct {
	six     bool
	prefix  uint8
	address [16]byte
}

func (v networkAddress) bytes() []byte {
	if v.six {
		return v.address[:]
	}
	return v.address[:4]
}

func (v networkAddress) family() uint8 {
	if v.six {
		return 6
	}
	return 4
}

func (v networkAddress) wrap() checkruntime.NetworkValue {
	word := func(index int) int { return int(v.address[2*index])<<8 | int(v.address[2*index+1]) }
	return checkruntime.NetworkValue{Kind: checkruntime.NetworkValueValue, Value: checkruntime.NetworkAddress{
		Family: int(v.family()), Prefix: int(v.prefix),
		Word0: word(0), Word1: word(1), Word2: word(2), Word3: word(3),
		Word4: word(4), Word5: word(5), Word6: word(6), Word7: word(7),
	}}
}

func unwrapNetwork(payload checkruntime.NetworkAddress) networkAddress {
	value := networkAddress{six: payload.Family == 6, prefix: uint8(payload.Prefix)}
	words := [8]int{payload.Word0, payload.Word1, payload.Word2, payload.Word3, payload.Word4, payload.Word5, payload.Word6, payload.Word7}
	for index, word := range words {
		value.address[2*index] = byte(word >> 8)
		value.address[2*index+1] = byte(word)
	}
	return value
}

func (v networkAddress) text(cidr bool) string {
	return pg_catalog.NetworkToText(v.wrap(), cidr).Value
}

func (v networkAddress) compare(other networkAddress) int {
	// Only the sign: the server's difference of two bytes is its C library's.
	return cmp.Compare(pg_catalog.NetworkCmp7dun(v.wrap(), other.wrap(), false, true).Value, 0)
}

func (v networkAddress) addr() netip.Addr {
	addr, _ := netip.AddrFromSlice(v.bytes())
	return addr
}

func networkResult(value checkruntime.NetworkValue) (networkAddress, error) {
	switch value.Kind {
	case checkruntime.NetworkValueValue:
		return unwrapNetwork(value.Value), nil
	case checkruntime.NetworkValueError:
		return networkAddress{}, refusal(value.Error)
	}
	panic("pgsid: the evaluator left a network address undecided")
}

func networkOf(b []byte, prefix uint8, cidr bool) (networkAddress, error) {
	return networkResult(pg_catalog.NetworkFromParts(b, int(prefix), cidr))
}

func networkFromNetip(prefix netip.Prefix, cidr bool) (networkAddress, error) {
	if !prefix.IsValid() {
		return networkAddress{}, errors.New("pgsid: an invalid netip.Prefix is no network address")
	}
	return networkOf(prefix.Addr().AsSlice(), uint8(prefix.Bits()), cidr)
}

// Inet is a PostgreSQL inet: an IPv4 or IPv6 address with the length of its network prefix. Its
// field is unexported, and what makes one refuses what the server refuses, with the server's error,
// a *SQLError. The zero value is 0.0.0.0/0.
type Inet struct{ held networkAddress }

// ParseInet reads text as the server reads an inet parameter.
func ParseInet(text string) (Inet, error) {
	held, err := networkResult(checkruntime.NetworkFromText(WrapText(text)))
	return Inet{held}, err
}

// MustParseInet is ParseInet for text known to be an inet; it panics on any other.
func MustParseInet(text string) Inet { return must(ParseInet(text)) }

// InetOf is the inet of an address's four or sixteen bytes and a prefix. Others are refused as the
// server's inet receive refuses them, with 22P03.
func InetOf(b []byte, prefix uint8) (Inet, error) {
	held, err := networkOf(b, prefix, false)
	return Inet{held}, err
}

// MustInetOf is InetOf for parts known to be an inet; it panics on any other.
func MustInetOf(b []byte, prefix uint8) Inet { return must(InetOf(b, prefix)) }

// InetFromNetipPrefix is the inet of a valid netip.Prefix.
func InetFromNetipPrefix(prefix netip.Prefix) (Inet, error) {
	held, err := networkFromNetip(prefix, false)
	return Inet{held}, err
}

// MustInetFromNetipPrefix is InetFromNetipPrefix for a valid prefix; it panics on any other.
func MustInetFromNetipPrefix(prefix netip.Prefix) Inet { return must(InetFromNetipPrefix(prefix)) }

// InetFromNetipAddr is the inet of the address alone, whose prefix is all of it. The zero netip.Addr
// is refused, and so is an address with a zone, which an inet does not hold.
func InetFromNetipAddr(addr netip.Addr) (Inet, error) {
	if addr.Zone() != "" {
		return Inet{}, fmt.Errorf("pgsid: an inet holds no zone, which %s has", addr)
	}
	return InetFromNetipPrefix(netip.PrefixFrom(addr, addr.BitLen()))
}

// MustInetFromNetipAddr is InetFromNetipAddr for an address known to be an inet; it panics on any
// other.
func MustInetFromNetipAddr(addr netip.Addr) Inet { return must(InetFromNetipAddr(addr)) }

// Cidr is a PostgreSQL cidr: a network, whose address has no bits set past its prefix. Its field is
// unexported, and what makes one refuses what the server refuses, with the server's error, a
// *SQLError. The zero value is 0.0.0.0/0.
type Cidr struct{ held networkAddress }

// ParseCidr reads text as the server reads a cidr parameter, a shortened IPv4 address included.
func ParseCidr(text string) (Cidr, error) {
	held, err := networkResult(checkruntime.CidrFromText(WrapText(text)))
	return Cidr{held}, err
}

// MustParseCidr is ParseCidr for text known to be a cidr; it panics on any other.
func MustParseCidr(text string) Cidr { return must(ParseCidr(text)) }

// CidrOf is the cidr of an address's four or sixteen bytes and a prefix. Others, and an address with
// bits set past the prefix, are refused as the server's cidr receive refuses them, with 22P03.
func CidrOf(b []byte, prefix uint8) (Cidr, error) {
	held, err := networkOf(b, prefix, true)
	return Cidr{held}, err
}

// MustCidrOf is CidrOf for parts known to be a cidr; it panics on any other.
func MustCidrOf(b []byte, prefix uint8) Cidr { return must(CidrOf(b, prefix)) }

// CidrFromInet is the network an inet is in, as the server's cast gives it: the bits past the prefix
// cleared.
func CidrFromInet(value Inet) Cidr {
	return UnwrapCidr(pg_catalog.Cidr6idb(value.held.wrap()).Value)
}

// CidrFromNetipPrefix is the cidr of a valid netip.Prefix, refused where its address has bits set
// past it, which the prefix's Masked clears.
func CidrFromNetipPrefix(prefix netip.Prefix) (Cidr, error) {
	held, err := networkFromNetip(prefix, true)
	return Cidr{held}, err
}

// MustCidrFromNetipPrefix is CidrFromNetipPrefix for a prefix known to be a cidr; it panics on any
// other.
func MustCidrFromNetipPrefix(prefix netip.Prefix) Cidr { return must(CidrFromNetipPrefix(prefix)) }

// Inet is the inet of the same address and prefix.
func (v Cidr) Inet() Inet { return Inet(v) }

// String is the server's text, whose prefix is left out where it is the whole address.
func (v Inet) String() string { return v.held.text(false) }

// String is the server's text, which always has the prefix.
func (v Cidr) String() string { return v.held.text(true) }

// Key is a text two addresses share exactly when they are equal.
func (v Inet) Key() string { return v.held.text(false) }

// Key is a text two networks share exactly when they are equal: the key of the inet equal to it, not
// its String.
func (v Cidr) Key() string { return v.held.text(false) }

// Family is the address family, as the server's family(): 4 for IPv4, 6 for IPv6.
func (v Inet) Family() uint8 { return v.held.family() }

// Prefix is the length of the network prefix in bits, at most 32 for IPv4 and 128 for IPv6.
func (v Inet) Prefix() uint8 { return v.held.prefix }

// Bytes is the address's four or sixteen bytes, without the prefix, a fresh copy on each call.
func (v Inet) Bytes() []byte { return v.held.bytes() }

// Addr is the address, without the prefix.
func (v Inet) Addr() netip.Addr { return v.held.addr() }

// NetipPrefix is the address and its prefix.
func (v Inet) NetipPrefix() netip.Prefix { return netip.PrefixFrom(v.Addr(), int(v.held.prefix)) }

// Equal is PostgreSQL's equality, that of the address, its family and its prefix, as == is.
func (v Inet) Equal(other Inet) bool { return v == other }

// Compare is -1, 0 or 1 in PostgreSQL's order: IPv4 first, then by network, prefix and address.
func (v Inet) Compare(other Inet) int { return v.held.compare(other.held) }

// ScanNetipPrefix reads the inet from pgx's inet codec.
func (v *Inet) ScanNetipPrefix(prefix netip.Prefix) error {
	if !prefix.IsValid() {
		return fmt.Errorf("cannot scan NULL into pgsid.Inet")
	}
	value, err := InetFromNetipPrefix(prefix)
	if err == nil {
		*v = value
	}
	return err
}

// NetipPrefixValue gives pgx's inet codec the inet.
func (v Inet) NetipPrefixValue() (netip.Prefix, error) { return v.NetipPrefix(), nil }

func (v Inet) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

// UnmarshalText reads text as ParseInet does.
func (v *Inet) UnmarshalText(text []byte) error {
	value, err := ParseInet(string(text))
	if err == nil {
		*v = value
	}
	return err
}

func (v Inet) MarshalJSON() ([]byte, error) { return json.Marshal(v.String()) }

// UnmarshalJSON reads a JSON string as ParseInet reads text.
func (v *Inet) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, v) }

// Family is the address family, as the server's family(): 4 for IPv4, 6 for IPv6.
func (v Cidr) Family() uint8 { return v.held.family() }

// Prefix is the length of the network prefix in bits, at most 32 for IPv4 and 128 for IPv6.
func (v Cidr) Prefix() uint8 { return v.held.prefix }

// Bytes is the address's four or sixteen bytes, without the prefix, a fresh copy on each call.
func (v Cidr) Bytes() []byte { return v.held.bytes() }

// Addr is the address, without the prefix.
func (v Cidr) Addr() netip.Addr { return v.held.addr() }

// NetipPrefix is the address and its prefix.
func (v Cidr) NetipPrefix() netip.Prefix { return netip.PrefixFrom(v.Addr(), int(v.held.prefix)) }

// Equal is PostgreSQL's equality, that of the address, its family and its prefix, as == is.
func (v Cidr) Equal(other Cidr) bool { return v == other }

// Compare is -1, 0 or 1 in PostgreSQL's order: IPv4 first, then by network, prefix and address.
func (v Cidr) Compare(other Cidr) int { return v.held.compare(other.held) }

// ScanNetipPrefix reads the cidr from pgx's inet codec.
func (v *Cidr) ScanNetipPrefix(prefix netip.Prefix) error {
	if !prefix.IsValid() {
		return fmt.Errorf("cannot scan NULL into pgsid.Cidr")
	}
	value, err := CidrFromNetipPrefix(prefix)
	if err == nil {
		*v = value
	}
	return err
}

// NetipPrefixValue gives pgx's inet codec the cidr.
func (v Cidr) NetipPrefixValue() (netip.Prefix, error) { return v.NetipPrefix(), nil }

func (v Cidr) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

// UnmarshalText reads text as ParseCidr does.
func (v *Cidr) UnmarshalText(text []byte) error {
	value, err := ParseCidr(string(text))
	if err == nil {
		*v = value
	}
	return err
}

func (v Cidr) MarshalJSON() ([]byte, error) { return json.Marshal(v.String()) }

// UnmarshalJSON reads a JSON string as ParseCidr reads text.
func (v *Cidr) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, v) }
