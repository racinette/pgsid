//! What an array, a range and a multirange each hold beside their values.

use std::sync::OnceLock;

use postgres_types::Type;

use crate::array::BoxError;
use crate::element::{name_cut, Element, TextKind};
use crate::server_encoding::of_settings;
use crate::{unanswered, Collation, ServerEncoding, Settings, SqlError};

// What a container of text carries once for all its values: which of the text types they are, the
// server's encoding, and the collation where it is known.
#[derive(Clone)]
pub(crate) struct CarriedText {
    pub(crate) kind: TextKind,
    pub(crate) encoding: Option<ServerEncoding>,
    pub(crate) collation: Option<Collation>,
}
impl CarriedText {
    // What a container made here carries. `name` is its type's, which a panic for an absent encoding has.
    #[track_caller]
    pub(crate) fn of_settings(name: &str, settings: &Settings, kind: TextKind, collation: &Collation) -> Self {
        let Some(encoding) = settings.server_encoding else {
            unanswered(name, "The server's encoding is not known.", &["serverEncoding"], None)
        };
        Self { kind, encoding: Some(encoding), collation: Some(collation.within(settings)) }
    }
    pub(crate) fn carry(&mut self, settings: &Settings) {
        self.encoding = self.encoding.or(settings.server_encoding);
        self.collation = self.collation.take().map(|collation| collation.within(settings));
    }
}

// A value of text made here, which the server's encoding must hold, and which is cut as the server cuts
// a name.
#[track_caller]
pub(crate) fn checked_text<T: Element>(
    name: &str,
    settings: &Settings,
    kind: TextKind,
    value: &mut T,
) -> Result<(), SqlError> {
    // The text of a value of a text type is its string.
    of_settings(name, settings, &value.element_text())?;
    if kind == TextKind::Name {
        if let Some(cut) = name_cut(settings, &value.element_text()) {
            value.cut(cut);
        }
    }
    Ok(())
}

// What the values of a container carry of the settings, without the rest.
pub(crate) fn carried_part(settings: &Settings) -> Box<Settings> {
    Box::new(Settings {
        server_encoding: settings.server_encoding,
        default_collation: settings.default_collation.clone(),
        default_ctype: settings.default_ctype.clone(),
        regex_character_profile: settings.regex_character_profile.clone(),
        max_identifier_bytes: settings.max_identifier_bytes,
        ..Settings::default()
    })
}

// A value as the server sent it, of which the parts are made when first needed: the type of the values in
// it, and how one of them is read.
pub(crate) struct Received<T> {
    pub(crate) item: Type,
    pub(crate) bytes: Vec<u8>,
    pub(crate) read: fn(&Type, Option<&[u8]>) -> Result<T, BoxError>,
}
impl<T> Clone for Received<T> {
    fn clone(&self) -> Self {
        Self { item: self.item.clone(), bytes: self.bytes.clone(), read: self.read }
    }
}

// The evaluator's form of a value, what made it, and the settings it was made under.
#[derive(Clone)]
struct Made<V> {
    maker: (&'static str, &'static str),
    settings: Option<Settings>,
    value: V,
}
#[derive(Clone)]
pub(crate) struct Form<V>(OnceLock<Box<Made<V>>>);
impl<V: Clone> Form<V> {
    pub(crate) const fn new() -> Self {
        Self(OnceLock::new())
    }
    // The form `make` gives with whether it is kept. A kept one is given again to the same maker under the
    // same settings, where the maker reads any.
    pub(crate) fn get(
        &self,
        maker: (&'static str, &'static str),
        settings: Option<&Settings>,
        make: impl FnOnce() -> (V, bool),
    ) -> V {
        if let Some(made) = self.0.get() {
            if made.maker == maker && made.settings.as_ref() == settings {
                return made.value.clone();
            }
        }
        let (value, kept) = make();
        if kept {
            let _ = self.0.set(Box::new(Made { maker, settings: settings.cloned(), value: value.clone() }));
        }
        value
    }
}
