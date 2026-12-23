//! Whether a value holds a number that JSON does not write.

use std::fmt;

use serde::ser::{self, Serialize, Serializer};

/// Whether a value that serde_json wrote holds a number that is not finite, in whose place it writes
/// null.
pub(crate) fn holds_unwritten_number<T: Serialize + ?Sized>(value: &T) -> bool {
    value.serialize(Numbers).is_err()
}

// Reads a value and keeps nothing of it, up to the first number that is not finite.
#[derive(Clone, Copy)]
struct Numbers;

#[derive(Debug)]
struct NotFinite;
impl fmt::Display for NotFinite {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("a number is not finite")
    }
}
impl std::error::Error for NotFinite {}
impl ser::Error for NotFinite {
    fn custom<T: fmt::Display>(_: T) -> Self {
        Self
    }
}

type Read = Result<(), NotFinite>;

macro_rules! written {
    ($($method:ident($($type:ty),*))*) => {
        $(fn $method(self $(, _: $type)*) -> Read {
            Ok(())
        })*
    };
}
macro_rules! opened {
    ($($method:ident($($type:ty),*))*) => {
        $(fn $method(self $(, _: $type)*) -> Result<Self, NotFinite> {
            Ok(self)
        })*
    };
}

impl Serializer for Numbers {
    type Ok = ();
    type Error = NotFinite;
    type SerializeSeq = Self;
    type SerializeTuple = Self;
    type SerializeTupleStruct = Self;
    type SerializeTupleVariant = Self;
    type SerializeMap = Self;
    type SerializeStruct = Self;
    type SerializeStructVariant = Self;

    fn serialize_f32(self, value: f32) -> Read {
        value.is_finite().then_some(()).ok_or(NotFinite)
    }
    fn serialize_f64(self, value: f64) -> Read {
        value.is_finite().then_some(()).ok_or(NotFinite)
    }
    fn serialize_some<T: Serialize + ?Sized>(self, value: &T) -> Read {
        value.serialize(self)
    }
    fn serialize_newtype_struct<T: Serialize + ?Sized>(self, _: &'static str, value: &T) -> Read {
        value.serialize(self)
    }
    fn serialize_newtype_variant<T: Serialize + ?Sized>(self, _: &'static str, _: u32, _: &'static str, value: &T) -> Read {
        value.serialize(self)
    }
    fn collect_str<T: fmt::Display + ?Sized>(self, _: &T) -> Read {
        Ok(())
    }
    written! {
        serialize_bool(bool) serialize_i8(i8) serialize_i16(i16) serialize_i32(i32) serialize_i64(i64)
        serialize_i128(i128) serialize_u8(u8) serialize_u16(u16) serialize_u32(u32) serialize_u64(u64)
        serialize_u128(u128) serialize_char(char) serialize_str(&str) serialize_bytes(&[u8])
        serialize_none() serialize_unit() serialize_unit_struct(&'static str)
        serialize_unit_variant(&'static str, u32, &'static str)
    }
    opened! {
        serialize_seq(Option<usize>) serialize_tuple(usize)
        serialize_tuple_struct(&'static str, usize)
        serialize_tuple_variant(&'static str, u32, &'static str, usize)
        serialize_map(Option<usize>) serialize_struct(&'static str, usize)
        serialize_struct_variant(&'static str, u32, &'static str, usize)
    }
}

macro_rules! items {
    ($($trait:ident $method:ident)*) => {
        $(impl ser::$trait for Numbers {
            type Ok = ();
            type Error = NotFinite;
            fn $method<T: Serialize + ?Sized>(&mut self, value: &T) -> Read {
                value.serialize(*self)
            }
            fn end(self) -> Read {
                Ok(())
            }
        })*
    };
}
macro_rules! fields {
    ($($trait:ident)*) => {
        $(impl ser::$trait for Numbers {
            type Ok = ();
            type Error = NotFinite;
            fn serialize_field<T: Serialize + ?Sized>(&mut self, _: &'static str, value: &T) -> Read {
                value.serialize(*self)
            }
            fn end(self) -> Read {
                Ok(())
            }
        })*
    };
}
items!(SerializeSeq serialize_element SerializeTuple serialize_element SerializeTupleStruct serialize_field SerializeTupleVariant serialize_field);
fields!(SerializeStruct SerializeStructVariant);
impl ser::SerializeMap for Numbers {
    type Ok = ();
    type Error = NotFinite;
    // A key is written as a string, or refused.
    fn serialize_key<T: Serialize + ?Sized>(&mut self, _: &T) -> Read {
        Ok(())
    }
    fn serialize_value<T: Serialize + ?Sized>(&mut self, value: &T) -> Read {
        value.serialize(*self)
    }
    fn end(self) -> Read {
        Ok(())
    }
}
