use serde_json::{json, Value};

use crate::validate::Result;

// The public functions of a crate's files that take the crate's settings type first: free
// functions, and the functions of inherent implementations, each with its path, the value a
// method is called on, its other parameters and its result. A type of the crate is written from
// the crate's name, since the reader is outside it. A request gives the file sources
// ("sources"), the settings type's name ("settings") and the crate's name ("crate"). An item a
// macro declares is not read.
pub fn surface(request: &Value) -> Result<String> {
    let sources = request["sources"]
        .as_array()
        .ok_or("a surface request lists file sources")?;
    let settings = request["settings"]
        .as_str()
        .ok_or("a surface request names the settings type")?;
    let krate = request["crate"]
        .as_str()
        .ok_or("a surface request names the crate")?;
    let mut members = Vec::new();
    for source in sources {
        let text = source.as_str().ok_or("a file source is text")?;
        let file = syn::parse_file(text).map_err(|error| error.to_string())?;
        for item in &file.items {
            match item {
                syn::Item::Fn(function) if public(&function.vis) => {
                    let scope = Scope { krate, own: None, generics: names(&function.sig.generics) };
                    if let Some(member) = member(&function.sig, None, settings, &scope)? {
                        members.push(member);
                    }
                }
                syn::Item::Impl(block) if block.trait_.is_none() => {
                    let outer = names(&block.generics);
                    for item in &block.items {
                        let syn::ImplItem::Fn(function) = item else { continue };
                        if !public(&function.vis) {
                            continue;
                        }
                        let mut generics = outer.clone();
                        generics.extend(names(&function.sig.generics));
                        let scope = Scope { krate, own: Some(&block.self_ty), generics };
                        if let Some(member) =
                            member(&function.sig, Some(&block.self_ty), settings, &scope)?
                        {
                            members.push(member);
                        }
                    }
                }
                _ => {}
            }
        }
    }
    serde_json::to_string(&json!({ "members": members })).map_err(|error| error.to_string())
}

struct Scope<'a> {
    krate: &'a str,
    own: Option<&'a syn::Type>,
    generics: Vec<String>,
}

fn public(visibility: &syn::Visibility) -> bool {
    matches!(visibility, syn::Visibility::Public(_))
}

fn names(generics: &syn::Generics) -> Vec<String> {
    generics.type_params().map(|parameter| parameter.ident.to_string()).collect()
}

// The settings type itself or a shared reference to it.
fn takes(ty: &syn::Type, settings: &str) -> bool {
    match ty {
        syn::Type::Reference(reference) if reference.mutability.is_none() => {
            takes(&reference.elem, settings)
        }
        syn::Type::Path(path) => {
            path.qself.is_none()
                && path.path.segments.last().is_some_and(|segment| {
                    segment.ident == settings && segment.arguments.is_none()
                })
        }
        _ => false,
    }
}

fn member(
    signature: &syn::Signature,
    own: Option<&syn::Type>,
    settings: &str,
    scope: &Scope,
) -> Result<Option<Value>> {
    let mut inputs = signature.inputs.iter();
    let mut first = inputs.next();
    let receiver = match first {
        Some(syn::FnArg::Receiver(receiver)) => {
            first = inputs.next();
            Some(receiver)
        }
        _ => None,
    };
    let Some(syn::FnArg::Typed(first)) = first else { return Ok(None) };
    if !takes(&first.ty, settings) {
        return Ok(None);
    }
    let name = signature.ident.to_string();
    if !signature.generics.params.is_empty() || signature.asyncness.is_some() {
        return Err(format!("{name}: a member taking the settings is neither generic nor async"));
    }
    let mut path = Vec::new();
    if let Some(own) = own {
        let syn::Type::Path(own) = own else {
            return Err(format!("{name}: its implementation is of a type without a name"));
        };
        if !scope.generics.is_empty() {
            return Err(format!("{name}: a member taking the settings is of no generic type"));
        }
        path.push(own.path.segments.last().ok_or("an empty path")?.ident.to_string());
    }
    path.push(name.clone());
    let mut parameters = Vec::new();
    for input in inputs {
        let syn::FnArg::Typed(input) = input else {
            return Err(format!("{name}: a receiver after the first parameter"));
        };
        let syn::Pat::Ident(pattern) = &*input.pat else {
            return Err(format!("{name}: a parameter that is no name"));
        };
        parameters
            .push(json!({ "name": pattern.ident.to_string(), "type": ty(&input.ty, scope)? }));
    }
    let mut member = json!({ "path": path, "parameters": parameters });
    if let Some(receiver) = receiver {
        member["receiver"] = ty(&receiver.ty, scope)?;
    }
    if let syn::ReturnType::Type(_, result) = &signature.output {
        member["result"] = ty(result, scope)?;
    }
    Ok(Some(member))
}

const KNOWN: &[&str] = &[
    "bool", "char", "str", "i8", "i16", "i32", "i64", "i128", "isize", "u8", "u16", "u32", "u64",
    "u128", "usize", "f32", "f64", "String", "Vec", "Option", "Result", "Box",
];

fn ty(ty: &syn::Type, scope: &Scope) -> Result<Value> {
    match ty {
        syn::Type::Reference(reference) => {
            let mut value = json!({ "kind": "reference", "type": self::ty(&reference.elem, scope)? });
            if reference.mutability.is_some() {
                value["mutable"] = json!(true);
            }
            if let Some(lifetime) = &reference.lifetime {
                value["lifetime"] = json!(lifetime.ident.to_string());
            }
            Ok(value)
        }
        syn::Type::Slice(slice) => Ok(json!({ "kind": "slice", "type": self::ty(&slice.elem, scope)? })),
        syn::Type::Tuple(tuple) => Ok(json!({
            "kind": "tuple",
            "items": tuple.elems.iter().map(|item| self::ty(item, scope)).collect::<Result<Vec<_>>>()?,
        })),
        syn::Type::Paren(inner) => self::ty(&inner.elem, scope),
        syn::Type::Path(path) if path.qself.is_none() => {
            let segments = &path.path.segments;
            let first = segments.first().ok_or("an empty path")?.ident.to_string();
            if segments.len() == 1 && first == "Self" {
                return self::ty(scope.own.ok_or("Self outside an implementation")?, scope);
            }
            if segments.iter().rev().skip(1).any(|segment| !segment.arguments.is_none()) {
                return Err("a path with arguments before its last name".into());
            }
            let mut names: Vec<String> =
                segments.iter().map(|segment| segment.ident.to_string()).collect();
            if first == "super" || first == "self" {
                return Err(format!("a path from {first}, which names nothing outside the crate"));
            } else if first == "crate" {
                names[0] = scope.krate.to_owned();
            } else if path.path.leading_colon.is_some() {
                names.insert(0, String::new());
            } else if segments.len() == 1
                && !KNOWN.contains(&first.as_str())
                && !scope.generics.contains(&first)
            {
                names.insert(0, scope.krate.to_owned());
            }
            let mut value = json!({ "kind": "path", "path": names });
            match &segments.last().ok_or("an empty path")?.arguments {
                syn::PathArguments::None => {}
                syn::PathArguments::AngleBracketed(arguments) => {
                    let mut generics = Vec::new();
                    for argument in &arguments.args {
                        generics.push(match argument {
                            syn::GenericArgument::Type(item) => self::ty(item, scope)?,
                            syn::GenericArgument::Lifetime(lifetime) => {
                                json!({ "kind": "lifetime", "name": lifetime.ident.to_string() })
                            }
                            _ => return Err("a generic argument that is no type".into()),
                        });
                    }
                    value["generics"] = json!(generics);
                }
                syn::PathArguments::Parenthesized(_) => {
                    return Err("a function trait in a member's signature".into())
                }
            }
            Ok(value)
        }
        _ => Err("a type a binding does not write".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::surface;
    use serde_json::{json, Value};

    fn read(source: &str) -> Value {
        let request = json!({ "sources": [source], "settings": "Settings", "crate": "pgsid" });
        serde_json::from_str(&surface(&request).unwrap()).unwrap()
    }

    #[test]
    fn lists_public_functions_whose_first_parameter_is_the_settings() {
        let read = read(
            "pub fn free(settings: &Settings, text: &str) -> Result<Parsed, ExpressionError> { todo!() }
             pub fn plain(text: &str) -> bool { true }
             fn private(settings: &Settings) {}
             pub struct Parsed;
             impl Parsed {
                 pub fn parse(settings: &Settings, text: &str) -> Result<Self, crate::SqlError> { todo!() }
                 pub fn is_whole(&self, settings: &Settings) -> Result<bool, ExpressionError> { todo!() }
                 pub fn text(&self) -> &str { todo!() }
                 fn hidden(&self, settings: &Settings) {}
             }
             impl std::str::FromStr for Parsed {
                 type Err = ();
                 fn from_str(text: &str) -> Result<Self, ()> { todo!() }
             }",
        );
        let members = read["members"].as_array().unwrap();
        let paths: Vec<_> = members.iter().map(|member| member["path"].clone()).collect();
        assert_eq!(paths, [json!(["free"]), json!(["Parsed", "parse"]), json!(["Parsed", "is_whole"])]);
        assert_eq!(
            members[0]["result"],
            json!({ "kind": "path", "path": ["Result"], "generics": [
                { "kind": "path", "path": ["pgsid", "Parsed"] },
                { "kind": "path", "path": ["pgsid", "ExpressionError"] },
            ] })
        );
        assert_eq!(members[1]["result"]["generics"][0], json!({ "kind": "path", "path": ["pgsid", "Parsed"] }));
        assert_eq!(members[1]["result"]["generics"][1], json!({ "kind": "path", "path": ["pgsid", "SqlError"] }));
        assert_eq!(
            members[2]["receiver"],
            json!({ "kind": "reference", "type": { "kind": "path", "path": ["pgsid", "Parsed"] } })
        );
        assert_eq!(members[2]["parameters"], json!([]));
        assert_eq!(
            members[0]["parameters"],
            json!([{ "name": "text", "type": { "kind": "reference", "type": { "kind": "path", "path": ["str"] } } }])
        );
    }

    #[test]
    fn refuses_a_signature_a_binding_cannot_write() {
        let request = json!({
            "sources": ["pub fn each<T>(settings: &Settings, item: T) {}"],
            "settings": "Settings",
            "crate": "pgsid",
        });
        assert!(surface(&request).unwrap_err().contains("neither generic nor async"));
    }
}
