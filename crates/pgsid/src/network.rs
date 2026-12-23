//! PostgreSQL's network addresses.

use std::cmp::Ordering;
use std::error::Error;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::str::FromStr;

use bytes::{Buf, BufMut, BytesMut};
use postgres_types::{to_sql_checked, FromSql, IsNull, ToSql, Type};

use super::evaluator::{checkruntime as runtime, pg_catalog as operations};
use super::temporal::accepts_base;
use super::{wrap, SqlError};

type BoxError = Box<dyn Error + Sync + Send>;

/// A PostgreSQL inet: an IPv4 or IPv6 address with the length of its network prefix. It is made from
/// text, read as the server reads an inet parameter, from the address's bytes and a prefix, or from
/// a `std::net` address, and its stored form is private:
///
/// ```compile_fail
/// let words = pgsid::Inet::parse("10.0.0.1").unwrap().payload;
/// ```
#[derive(Clone, Copy)]
pub struct Inet {
    payload: runtime::NetworkAddress,
}

/// A PostgreSQL cidr: a network, whose address has no bits set past its prefix. It is made as an
/// inet is, or from one, and its stored form is private:
///
/// ```compile_fail
/// let words = pgsid::Cidr::parse("10.0.0.0/8").unwrap().payload;
/// ```
#[derive(Clone, Copy)]
pub struct Cidr {
    payload: runtime::NetworkAddress,
}

fn made(value: runtime::NetworkValue) -> Result<runtime::NetworkAddress, SqlError> {
    match value {
        runtime::NetworkValue::Value(payload) => Ok(payload),
        runtime::NetworkValue::Error(error) => Err(super::check::refusal(error)),
        _ => panic!("the evaluator left a network address undecided"),
    }
}

fn octets(payload: &runtime::NetworkAddress) -> [u8; 16] {
    let words = [
        payload.word0,
        payload.word1,
        payload.word2,
        payload.word3,
        payload.word4,
        payload.word5,
        payload.word6,
        payload.word7,
    ];
    let mut bytes = [0; 16];
    for (index, word) in words.iter().enumerate() {
        bytes[index * 2] = (word >> 8) as u8;
        bytes[index * 2 + 1] = (word & 0xff) as u8;
    }
    bytes
}

fn address(payload: &runtime::NetworkAddress) -> IpAddr {
    let bytes = octets(payload);
    if payload.family == 4 {
        IpAddr::V4(Ipv4Addr::new(bytes[0], bytes[1], bytes[2], bytes[3]))
    } else {
        IpAddr::V6(Ipv6Addr::from(bytes))
    }
}

fn payload_of(bytes: &[u8], prefix: u8) -> runtime::NetworkAddress {
    let word = |index: usize| match bytes.get(index * 2..index * 2 + 2) {
        Some(pair) => i32::from(u16::from_be_bytes([pair[0], pair[1]])),
        None => 0,
    };
    runtime::NetworkAddress {
        family: if bytes.len() == 4 { 4 } else { 6 },
        prefix: i32::from(prefix),
        word0: word(0),
        word1: word(1),
        word2: word(2),
        word3: word(3),
        word4: word(4),
        word5: word(5),
        word6: word(6),
        word7: word(7),
    }
}

// The families' numbers in the binary format.
const IPV4: u8 = 2;
const IPV6: u8 = 3;

fn received(mut raw: &[u8]) -> Result<runtime::NetworkAddress, BoxError> {
    if raw.remaining() < 4 {
        return Err("invalid network address".into());
    }
    let (family, prefix, _cidr, length) = (raw.get_u8(), raw.get_u8(), raw.get_u8(), raw.get_u8());
    if raw.len() != usize::from(length)
        || !matches!((family, length), (IPV4, 4) | (IPV6, 16))
        || usize::from(prefix) > raw.len() * 8
    {
        return Err("invalid network address".into());
    }
    Ok(payload_of(raw, prefix))
}

macro_rules! network {
    ($type:ident, $wrap:path, $sql:expr, $name:literal, $cidr:literal, $from_text:path) => {
        impl $type {
            fn made(value: runtime::NetworkValue) -> Result<Self, SqlError> {
                made(value).map(Self::of_payload)
            }

            /// Reads text as the server reads a parameter of the type. Anything else is refused with
            /// the server's error.
            pub fn parse(text: &str) -> Result<Self, SqlError> {
                Self::made($from_text(wrap::text(text)))
            }

            /// The address of four or sixteen bytes with a prefix, refused as the server's binary
            /// input refuses them, with 22P03.
            pub fn of(bytes: &[u8], prefix: u8) -> Result<Self, SqlError> {
                Self::made(operations::network_from_parts(bytes.to_vec(), i32::from(prefix), $cidr))
            }

            /// The address family, as the server's `family()`: 4 for IPv4, 6 for IPv6.
            pub fn family(&self) -> u8 {
                self.payload.family as u8
            }

            /// The length of the network prefix in bits, at most 32 for IPv4 and 128 for IPv6.
            pub fn prefix(&self) -> u8 {
                self.payload.prefix as u8
            }

            /// The address's four or sixteen bytes, without the prefix.
            pub fn to_bytes(&self) -> Vec<u8> {
                octets(&self.payload)[..if self.payload.family == 4 { 4 } else { 16 }].to_vec()
            }

            /// The address, without the prefix.
            pub fn address(&self) -> IpAddr {
                address(&self.payload)
            }

            /// A text two values share exactly when they are equal, and an inet with the cidr equal
            /// to it.
            pub fn key(&self) -> String {
                self.text(false)
            }

            fn text(&self, cidr: bool) -> String {
                match operations::network_to_text($wrap(self), cidr) {
                    runtime::TextValue::Value(text) => text,
                    _ => unreachable!("a network address has text"),
                }
            }

            pub(crate) fn payload(&self) -> runtime::NetworkAddress {
                self.payload
            }

            pub(crate) fn of_payload(payload: runtime::NetworkAddress) -> Self {
                Self { payload }
            }
        }

        /// PostgreSQL's equality: the same address, family and prefix.
        impl PartialEq for $type {
            fn eq(&self, other: &Self) -> bool {
                self.cmp(other) == Ordering::Equal
            }
        }

        impl Eq for $type {}

        impl PartialOrd for $type {
            fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
                Some(self.cmp(other))
            }
        }

        /// PostgreSQL's order: IPv4 first, then by network, prefix and address.
        impl Ord for $type {
            fn cmp(&self, other: &Self) -> Ordering {
                // Only the sign: the server's difference of two bytes is its C library's.
                match operations::sql__pg_catalog__network_cmp__7dun($wrap(self), $wrap(other), false, true) {
                    runtime::Int4Value::Value(order) => order.cmp(&0),
                    _ => panic!("the evaluator left a comparison of network addresses undecided"),
                }
            }
        }

        impl Hash for $type {
            fn hash<H: Hasher>(&self, state: &mut H) {
                (self.family(), self.prefix(), octets(&self.payload)).hash(state);
            }
        }

        /// The address alone, whose prefix is all of it.
        impl From<IpAddr> for $type {
            fn from(address: IpAddr) -> Self {
                match address {
                    IpAddr::V4(address) => address.into(),
                    IpAddr::V6(address) => address.into(),
                }
            }
        }

        /// The address alone, whose prefix is all of it.
        impl From<Ipv4Addr> for $type {
            fn from(address: Ipv4Addr) -> Self {
                Self::of_payload(payload_of(&address.octets(), 32))
            }
        }

        /// The address alone, whose prefix is all of it.
        impl From<Ipv6Addr> for $type {
            fn from(address: Ipv6Addr) -> Self {
                Self::of_payload(payload_of(&address.octets(), 128))
            }
        }

        impl FromStr for $type {
            type Err = SqlError;
            fn from_str(text: &str) -> Result<Self, SqlError> {
                Self::parse(text)
            }
        }

        impl fmt::Display for $type {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str(&self.text($cidr))
            }
        }

        impl fmt::Debug for $type {
            fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(formatter, concat!($name, "({})"), self)
            }
        }

        impl<'a> FromSql<'a> for $type {
            fn from_sql(_: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
                received(raw).map(Self::of_payload)
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &$sql)
            }
        }

        impl ToSql for $type {
            fn to_sql(&self, _: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
                let bytes = self.to_bytes();
                let family = if bytes.len() == 4 { IPV4 } else { IPV6 };
                out.put_slice(&[family, self.prefix(), u8::from($cidr), bytes.len() as u8]);
                out.put_slice(&bytes);
                Ok(IsNull::No)
            }
            fn accepts(ty: &Type) -> bool {
                accepts_base(ty, &$sql)
            }
            to_sql_checked!();
        }

        impl serde::Serialize for $type {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.collect_str(self)
            }
        }

        impl<'de> serde::Deserialize<'de> for $type {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let text = <std::borrow::Cow<'de, str>>::deserialize(deserializer)?;
                Self::parse(&text).map_err(serde::de::Error::custom)
            }
        }
    };
}
network!(Inet, wrap::inet, Type::INET, "Inet", false, runtime::network_from_text);
network!(Cidr, wrap::cidr, Type::CIDR, "Cidr", true, runtime::cidr_from_text);

impl Cidr {
    /// The network an inet is in, as the server's cast gives it: the bits past the prefix cleared.
    pub fn from_inet(value: Inet) -> Self {
        Self::made(operations::sql__pg_catalog__cidr__6idb(wrap::inet(&value))).expect("an inet is in a network")
    }

    /// The inet of the same address and prefix.
    pub fn to_inet(&self) -> Inet {
        Inet::of_payload(self.payload)
    }
}

impl From<Cidr> for Inet {
    fn from(value: Cidr) -> Self {
        value.to_inet()
    }
}
