use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};

use syn::{punctuated::Punctuated, Expr, Fields, FnArg, Item, Pat, Stmt, Token, Type};

pub type Result<T> = std::result::Result<T, String>;

pub fn path_name(path: &syn::Path) -> String {
    path.segments
        .iter()
        .map(|segment| segment.ident.to_string())
        .collect::<Vec<_>>()
        .join("::")
}

pub fn type_name(ty: &Type) -> Result<String> {
    match ty {
        Type::Reference(reference) if reference.mutability.is_none() => {
            Ok(format!("&{}", type_name(&reference.elem)?))
        }
        Type::Slice(slice) => Ok(format!("[{}]", type_name(&slice.elem)?)),
        Type::Path(path) if path.qself.is_none() && path.path.segments.len() == 1 => {
            let segment = &path.path.segments[0];
            let name = segment.ident.to_string();
            match &segment.arguments {
                syn::PathArguments::None => Ok(name),
                syn::PathArguments::AngleBracketed(arguments) if name != "Vec" => {
                    if !matches!(
                        name.as_str(),
                        "usize" | "u16" | "u32" | "i32" | "i64" | "f64" | "bool" | "char" | "str"
                    ) && arguments.args.len() == 1
                        && matches!(&arguments.args[0], syn::GenericArgument::Lifetime(_))
                    {
                        Ok(name)
                    } else {
                        Err(format!("unsupported type arguments for {name}"))
                    }
                }
                syn::PathArguments::AngleBracketed(arguments) if name == "Vec" => {
                    if arguments.args.len() != 1 {
                        return Err("Vec must have one type argument".into());
                    }
                    match &arguments.args[0] {
                        syn::GenericArgument::Type(inner) => {
                            Ok(format!("Vec<{}>", type_name(inner)?))
                        }
                        _ => Err("Vec type argument is not a type".into()),
                    }
                }
                _ => Err(format!("unsupported type arguments for {name}")),
            }
        }
        _ => Err(format!("unsupported Rust type: {ty:?}")),
    }
}

pub fn pattern_ident(pattern: &Pat) -> Result<(String, bool)> {
    match pattern {
        Pat::Ident(ident) => Ok((ident.ident.to_string(), ident.mutability.is_some())),
        Pat::Type(typed) => pattern_ident(&typed.pat),
        _ => Err("only identifier bindings are in the subset".into()),
    }
}

/// Whether an attribute is `#[doc(hidden)]`.
pub fn doc_hidden(attribute: &syn::Attribute) -> bool {
    attribute.path().is_ident("doc")
        && attribute
            .parse_args::<syn::Ident>()
            .is_ok_and(|argument| argument == "hidden")
}

/// Whether a function or struct is marked `#[doc(hidden)] pub`: an item generated code names from
/// outside the crate. It is exported as a crate-visible item is and its callers are as trusted.
/// The mark stands on a `pub` item only.
pub fn generated_item(attrs: &[syn::Attribute], visibility: &syn::Visibility) -> Result<bool> {
    if !attrs.iter().any(doc_hidden) {
        return Ok(false);
    }
    if !matches!(visibility, syn::Visibility::Public(_)) {
        return Err("#[doc(hidden)] marks a pub function or struct generated code names".into());
    }
    Ok(true)
}

fn derives(attrs: &[syn::Attribute]) -> Result<BTreeSet<String>> {
    let mut names = BTreeSet::new();
    for attribute in attrs {
        if doc_hidden(attribute) {
            continue;
        }
        if !attribute.path().is_ident("derive") {
            return Err("only #[derive(...)] attributes are in this subset".into());
        }
        let parsed: Punctuated<syn::Path, Token![,]> = attribute
            .parse_args_with(Punctuated::parse_terminated)
            .map_err(|error| error.to_string())?;
        for path in parsed {
            let name = path_name(&path);
            if !matches!(name.as_str(), "Clone" | "Copy" | "PartialEq" | "Eq") {
                return Err(format!("derive({name}) needs an explicit lowering rule"));
            }
            names.insert(name);
        }
    }
    if names.contains("Copy") && !names.contains("Clone") {
        return Err("derive(Copy) requires Clone".into());
    }
    if names.contains("Eq") && !names.contains("PartialEq") {
        return Err("derive(Eq) requires PartialEq".into());
    }
    Ok(names)
}

fn scalar(name: &str) -> bool {
    matches!(
        name,
        "usize" | "u32" | "i32" | "i64" | "f64" | "bool" | "char" | "&str" | "String"
    )
}

// Bytes owned or borrowed. Nothing writes a byte in place, so both targets share them as they
// share text, and compare them by their contents.
fn bytes(name: &str) -> bool {
    matches!(name, "Vec<u8>" | "&[u8]")
}

pub fn inspect(file: &syn::File) -> Result<()> {
    let mut copy = BTreeSet::new();
    let mut equality = BTreeSet::new();
    let mut enums: BTreeMap<String, Vec<Option<String>>> = BTreeMap::new();
    for item in &file.items {
        crate::checked_item::enter(item);
        match item {
            Item::Const(item) => {
                type_name(&item.ty)?;
            }
            Item::Struct(item) => {
                let name = item.ident.to_string();
                if !matches!(item.fields, Fields::Named(_)) {
                    return Err(format!("{name}: only named struct fields are supported"));
                }
                generated_item(&item.attrs, &item.vis)
                    .map_err(|error| format!("{name}: {error}"))?;
                let traits = derives(&item.attrs).map_err(|error| format!("{name}: {error}"))?;
                if traits.contains("Copy") {
                    copy.insert(name.clone());
                }
                if traits.contains("PartialEq") {
                    equality.insert(name);
                }
            }
            Item::Enum(item) => {
                let name = item.ident.to_string();
                if item.attrs.iter().any(doc_hidden) {
                    return Err(format!("{name}: #[doc(hidden)] marks no enum"));
                }
                let traits = derives(&item.attrs).map_err(|error| format!("{name}: {error}"))?;
                if traits.contains("Copy") {
                    copy.insert(name.clone());
                }
                if traits.contains("PartialEq") {
                    equality.insert(name.clone());
                }
                let mut variants = Vec::new();
                for variant in &item.variants {
                    if !variant.attrs.is_empty() || variant.discriminant.is_some() {
                        return Err(format!(
                            "{name}: variant attributes and discriminants are outside the subset"
                        ));
                    }
                    let payload = match &variant.fields {
                        Fields::Unit => None,
                        Fields::Unnamed(fields) if fields.unnamed.len() == 1 => {
                            Some(type_name(&fields.unnamed[0].ty)?)
                        }
                        _ => {
                            return Err(format!(
                                "{name}: variant {} has unsupported fields",
                                variant.ident
                            ))
                        }
                    };
                    variants.push(payload);
                }
                enums.insert(name, variants);
            }
            Item::Fn(function) => {
                generated_item(&function.attrs, &function.vis)
                    .map_err(|error| format!("{}: {error}", function.sig.ident))?;
                if function.attrs.iter().any(|attribute| !doc_hidden(attribute))
                    || !function.sig.generics.params.is_empty()
                    || function.sig.asyncness.is_some()
                    || function.sig.constness.is_some()
                    || function.sig.unsafety.is_some()
                    || function.sig.abi.is_some()
                {
                    return Err(format!(
                        "{}: function modifiers are outside the subset",
                        function.sig.ident
                    ));
                }
            }
            _ => return Err("top-level Rust item is outside the subset".into()),
        }
    }
    crate::checked_item::leave();
    for item in &file.items {
        crate::checked_item::enter(item);
        match item {
            Item::Struct(structure) => {
                let name = structure.ident.to_string();
                let Fields::Named(fields) = &structure.fields else {
                    unreachable!()
                };
                for field in &fields.named {
                    let ty = type_name(&field.ty)?;
                    if !field.attrs.is_empty() {
                        return Err(format!("{name}: field attributes are outside the subset"));
                    }
                    if copy.contains(&name)
                        && (ty == "String" || (!scalar(&ty) && !copy.contains(&ty)))
                    {
                        return Err(format!(
                            "{name}: Copy field type {ty} has no target lowering"
                        ));
                    }
                    if equality.contains(&name)
                        && !scalar(&ty)
                        && !bytes(&ty)
                        && !equality.contains(&ty)
                    {
                        return Err(format!(
                            "{name}: equality field type {ty} has no target lowering"
                        ));
                    }
                }
            }
            Item::Enum(enumeration) => {
                let name = enumeration.ident.to_string();
                for payload in &enums[&name] {
                    if let Some(ty) = payload {
                        if copy.contains(&name)
                            && (ty == "String" || (!scalar(ty) && !copy.contains(ty)))
                        {
                            return Err(format!(
                                "{name}: Copy payload type {ty} has no target lowering"
                            ));
                        }
                        if equality.contains(&name)
                            && !scalar(ty)
                            && !bytes(ty)
                            && !equality.contains(ty)
                        {
                            return Err(format!(
                                "{name}: equality payload type {ty} has no target lowering"
                            ));
                        }
                    }
                }
            }
            _ => {}
        }
    }
    crate::checked_item::leave();
    Ok(())
}

#[derive(Default)]
pub(crate) struct Semantics {
    pub(crate) return_type: Option<String>,
    pub(crate) fields: BTreeMap<String, BTreeMap<String, String>>,
    pub(crate) copy: BTreeSet<String>,
    pub(crate) clone: BTreeSet<String>,
    pub(crate) equality: BTreeSet<String>,
    pub(crate) variants: BTreeMap<(String, String), Option<String>>,
    pub(crate) functions: BTreeMap<String, (Vec<String>, String)>,
}

fn shared_vector_element(name: &str, semantics: &Semantics) -> Option<String> {
    let element = vector_element_type(name, semantics)?;
    if name.starts_with("Vec<")
        && !shared_owned_payload(&element, semantics, &mut BTreeMap::new(), 0)
    {
        return None;
    }
    Some(element)
}

fn vector_element_type(name: &str, semantics: &Semantics) -> Option<String> {
    if let Some(element) = name
        .strip_prefix("&[")
        .and_then(|value| value.strip_suffix(']'))
    {
        return Some(element.to_string());
    }
    let element = name.strip_prefix("Vec<")?.strip_suffix('>')?;
    if element == "char"
        || element == "usize"
        || element == "u8"
        || (semantics.fields.contains_key(element)
            && (semantics.copy.contains(element) || semantics.clone.contains(element)))
        || (semantics.clone.contains(element)
            && semantics.variants.keys().any(|(owner, _)| owner == element))
    {
        Some(element.to_string())
    } else {
        None
    }
}

#[derive(Clone)]
pub(crate) struct Binding {
    pub(crate) ty: String,
    pub(crate) mutable: bool,
}

pub(crate) type Bindings = BTreeMap<String, Binding>;

// The bindings a block sees: its own over those of the scopes around it, so entering a block does
// not copy every binding in scope, the module's constants among them.
struct Scope<'a> {
    outer: Option<&'a Scope<'a>>,
    own: Cow<'a, Bindings>,
}

impl<'a> Scope<'a> {
    fn over(bindings: &'a Bindings) -> Self {
        Self {
            outer: None,
            own: Cow::Borrowed(bindings),
        }
    }

    fn inner(&self) -> Scope<'_> {
        Scope {
            outer: Some(self),
            own: Cow::Owned(Bindings::new()),
        }
    }

    fn get(&self, name: &str) -> Option<&Binding> {
        self.own
            .get(name)
            .or_else(|| self.outer.and_then(|outer| outer.get(name)))
    }

    fn insert(&mut self, name: String, binding: Binding) {
        self.own.to_mut().insert(name, binding);
    }
}

fn assignment_root(value: &Expr) -> Option<String> {
    match value {
        Expr::Path(path) if path.path.segments.len() == 1 => Some(path_name(&path.path)),
        Expr::Field(field) => assignment_root(&field.base),
        Expr::Index(index) => assignment_root(&index.expr),
        Expr::Paren(paren) => assignment_root(&paren.expr),
        Expr::Group(group) => assignment_root(&group.expr),
        _ => None,
    }
}

fn is_new_index_vector(value: &Expr) -> bool {
    matches!(value,
        Expr::Call(call)
        if call.args.is_empty()
            && matches!(&*call.func, Expr::Path(path) if path_name(&path.path) == "Vec::new"))
}

fn numeric(name: &str) -> bool {
    matches!(name, "usize" | "u32" | "i32" | "i64" | "f64")
}

fn checked_arithmetic(name: &str) -> bool {
    matches!(name, "usize" | "u32")
}

fn shared_owned_payload(
    name: &str,
    semantics: &Semantics,
    visiting: &mut BTreeMap<String, usize>,
    vector_depth: usize,
) -> bool {
    if scalar(name) || name == "u8" || semantics.copy.contains(name) {
        return true;
    }
    if let Some(previous_depth) = visiting.get(name) {
        return vector_depth > *previous_depth;
    }
    visiting.insert(name.to_string(), vector_depth);
    let valid = if name.starts_with("Vec<") {
        vector_element_type(name, semantics).is_some_and(|element| {
            shared_owned_payload(&element, semantics, visiting, vector_depth + 1)
        })
    } else if let Some(fields) = semantics.fields.get(name) {
        fields
            .values()
            .all(|field| shared_owned_payload(field, semantics, visiting, vector_depth))
    } else if semantics.clone.contains(name) {
        let variants = semantics
            .variants
            .iter()
            .filter(|((owner, _), _)| owner == name);
        let mut found = false;
        let mut valid = true;
        for (_, payload) in variants {
            found = true;
            if let Some(payload) = payload {
                if !shared_owned_payload(payload, semantics, visiting, vector_depth) {
                    valid = false;
                }
            }
        }
        found && valid
    } else {
        false
    };
    visiting.remove(name);
    valid
}

fn check_if_methods(branch: &syn::ExprIf, locals: &Scope, semantics: &Semantics) -> Result<()> {
    if let Expr::Let(binding) = &*branch.cond {
        if let Pat::Path(pattern) = &*binding.pat {
            let name = pattern.path.segments[0].ident.to_string();
            let variant = pattern.path.segments[1].ident.to_string();
            if semantics.variants.get(&(name.clone(), variant)) != Some(&None) {
                return Err("if-let unit pattern must name a declared unit variant".into());
            }
            if infer_expr_type(&binding.expr, locals, semantics)?.as_deref() != Some(&name) {
                return Err("if-let source type differs from its enum pattern".into());
            }
            return check_body_methods(&branch.then_branch, &mut locals.inner(), semantics);
        }
        let Pat::TupleStruct(pattern) = &*binding.pat else {
            return Err("if-let needs a payload enum variant".into());
        };
        let name = pattern.path.segments[0].ident.to_string();
        let variant = pattern.path.segments[1].ident.to_string();
        let payload = semantics
            .variants
            .get(&(name.clone(), variant))
            .and_then(Clone::clone)
            .ok_or("if-let pattern is not a payload enum variant")?;
        if !shared_owned_payload(&payload, semantics, &mut BTreeMap::new(), 0) {
            return Err("if-let payload needs shared value semantics".into());
        }
        crate::inferred::record("if-let payload", &payload, pattern);
        if infer_expr_type(&binding.expr, locals, semantics)?.as_deref() != Some(&name) {
            return Err("if-let source type differs from its enum pattern".into());
        }
        let mut branch_locals = locals.inner();
        match &pattern.elems[0] {
            Pat::Ident(bound) => {
                branch_locals.insert(
                    bound.ident.to_string(),
                    Binding {
                        ty: payload,
                        mutable: false,
                    },
                );
            }
            Pat::Wild(_) => (),
            _ => return Err("if-let payload must be an identifier or wildcard".into()),
        }
        return check_body_methods(&branch.then_branch, &mut branch_locals, semantics);
    }
    infer_expr_type(&branch.cond, locals, semantics)?;
    check_body_methods(&branch.then_branch, &mut locals.inner(), semantics)?;
    if let Some((_, alternate)) = &branch.else_branch {
        match &**alternate {
            Expr::Block(alternate) => {
                check_body_methods(&alternate.block, &mut locals.inner(), semantics)?;
            }
            Expr::If(alternate) => check_if_methods(alternate, locals, semantics)?,
            _ => unreachable!(),
        }
    }
    Ok(())
}

fn infer_expr_type(value: &Expr, locals: &Scope, semantics: &Semantics) -> Result<Option<String>> {
    if let Some((input, _, expected, result)) = crate::syntax::float_bits(value) {
        if infer_expr_type(input, locals, semantics)?.as_deref() != Some(expected) {
            return Err(format!("float bit conversion requires {expected}"));
        }
        return Ok(Some(result.into()));
    }
    match value {
        Expr::Path(path) if path.path.segments.len() == 1 => Ok(locals
            .get(&path_name(&path.path))
            .map(|binding| binding.ty.clone())),
        Expr::Path(path) if path.path.segments.len() == 2 => {
            let name = path.path.segments[0].ident.to_string();
            let variant = path.path.segments[1].ident.to_string();
            if semantics.variants.get(&(name.clone(), variant)) != Some(&None) {
                return Err("path is not a unit enum variant".into());
            }
            Ok(Some(name))
        }
        Expr::Lit(syn::ExprLit {
            lit: syn::Lit::Int(number),
            ..
        }) => Ok(Some(
            if number.suffix() == "i64" {
                "i64"
            } else {
                "usize"
            }
            .into(),
        )),
        Expr::Lit(syn::ExprLit {
            lit: syn::Lit::Float(_),
            ..
        }) => Ok(Some("f64".into())),
        Expr::Lit(syn::ExprLit {
            lit: syn::Lit::Char(_),
            ..
        }) => Ok(Some("char".into())),
        Expr::Lit(syn::ExprLit {
            lit: syn::Lit::Bool(_),
            ..
        }) => Ok(Some("bool".into())),
        Expr::Lit(syn::ExprLit {
            lit: syn::Lit::Str(_),
            ..
        }) => Ok(Some("&str".into())),
        Expr::Paren(paren) => infer_expr_type(&paren.expr, locals, semantics),
        Expr::Group(group) => infer_expr_type(&group.expr, locals, semantics),
        Expr::Unary(unary) if matches!(unary.op, syn::UnOp::Neg(_)) => {
            let source = infer_expr_type(&unary.expr, locals, semantics)?;
            let literal = matches!(
                &*unary.expr,
                Expr::Lit(syn::ExprLit {
                    lit: syn::Lit::Int(_),
                    ..
                })
            );
            if source.as_deref() == Some("f64") {
                return Ok(Some("f64".into()));
            }
            if literal && source.as_deref() == Some("i64") {
                return Ok(Some("i64".into()));
            }
            if source.as_deref() != Some("i32") && !(literal && source.as_deref() == Some("usize"))
            {
                return Err("unary minus requires an i32 operand".into());
            }
            Ok(Some("i32".into()))
        }
        Expr::Reference(reference) => {
            let inner = infer_expr_type(&reference.expr, locals, semantics)?
                .ok_or("borrowed value has no shared type")?;
            if inner == "Vec<u8>" {
                return Ok(Some("&[u8]".into()));
            }
            if !semantics.fields.contains_key(&inner) {
                return Err("only declared structs can be borrowed".into());
            }
            Ok(Some(format!("&{inner}")))
        }
        Expr::Cast(cast) => {
            let target = type_name(&cast.ty)?;
            let source = infer_expr_type(&cast.expr, locals, semantics)?;
            if (matches!(target.as_str(), "u32" | "i32") && source.as_deref() == Some("char"))
                || (target == "usize" && matches!(source.as_deref(), Some("u16" | "u32")))
                || (target == "i64" && source.as_deref() == Some("i32"))
                || (target == "i32" && matches!(source.as_deref(), Some("i64" | "usize")))
                || (target == "f64" && source.as_deref() == Some("i32"))
                || (target == "i32" && source.as_deref() == Some("f64"))
                || (matches!(target.as_str(), "i32" | "usize") && source.as_deref() == Some("u8"))
                || (target == "u8" && matches!(source.as_deref(), Some("i32" | "usize")))
            {
                return Ok(Some(target));
            }
            Err("cast has no target lowering".into())
        }
        Expr::Binary(binary) => {
            let left = infer_expr_type(&binary.left, locals, semantics)?;
            let right = infer_expr_type(&binary.right, locals, semantics)?;
            if matches!(
                binary.op,
                syn::BinOp::Eq(_)
                    | syn::BinOp::Ne(_)
                    | syn::BinOp::Lt(_)
                    | syn::BinOp::Le(_)
                    | syn::BinOp::Gt(_)
                    | syn::BinOp::Ge(_)
            ) && (left.as_deref() == Some("i64") || right.as_deref() == Some("i64"))
                && left != right
            {
                return Err("i64 comparisons require i64 operands".into());
            }
            if left.as_deref() == Some("f64") || right.as_deref() == Some("f64") {
                if left != right {
                    return Err("f64 operations require explicitly typed f64 operands".into());
                }
                if !matches!(
                    binary.op,
                    syn::BinOp::Eq(_)
                        | syn::BinOp::Ne(_)
                        | syn::BinOp::Lt(_)
                        | syn::BinOp::Le(_)
                        | syn::BinOp::Gt(_)
                        | syn::BinOp::Ge(_)
                        | syn::BinOp::Add(_)
                        | syn::BinOp::Sub(_)
                        | syn::BinOp::Mul(_)
                        | syn::BinOp::Div(_)
                ) {
                    return Err("f64 operator is outside the subset".into());
                }
            }
            match binary.op {
                syn::BinOp::Eq(_) | syn::BinOp::Ne(_) => {
                    let ty = left
                        .or(right)
                        .ok_or("cannot resolve equality operand type")?;
                    if !scalar(&ty) && !bytes(&ty) && !semantics.equality.contains(&ty) {
                        return Err(format!("equality for {ty} has no target lowering"));
                    }
                    Ok(Some("bool".into()))
                }
                syn::BinOp::Lt(_) | syn::BinOp::Le(_) | syn::BinOp::Gt(_) | syn::BinOp::Ge(_) => {
                    let ty = left
                        .or(right)
                        .ok_or("cannot resolve ordering operand type")?;
                    if !numeric(&ty) {
                        return Err(format!("ordering for {ty} has no target lowering"));
                    }
                    Ok(Some("bool".into()))
                }
                syn::BinOp::Add(_)
                | syn::BinOp::Sub(_)
                | syn::BinOp::Mul(_)
                | syn::BinOp::Div(_)
                | syn::BinOp::Rem(_) => {
                    let signed_literal = |operand: &Expr, ty: &Option<String>| {
                        ty.as_deref() == Some("usize")
                            && matches!(
                                operand,
                                Expr::Lit(syn::ExprLit {
                                    lit: syn::Lit::Int(_),
                                    ..
                                })
                            )
                    };
                    if left.as_deref() == Some("f64") && right.as_deref() == Some("f64") {
                        if matches!(binary.op, syn::BinOp::Rem(_)) {
                            return Err("f64 remainder is outside the subset".into());
                        }
                        return Ok(Some("f64".into()));
                    }
                    if left.as_deref() == Some("i64") || right.as_deref() == Some("i64") {
                        if left.as_deref() != Some("i64") || right.as_deref() != Some("i64") {
                            return Err("i64 arithmetic requires i64 operands".into());
                        }
                        return Ok(Some("i64".into()));
                    }
                    if left.as_deref() == Some("i32") || right.as_deref() == Some("i32") {
                        if !(left.as_deref() == Some("i32") || signed_literal(&binary.left, &left))
                            || !(right.as_deref() == Some("i32")
                                || signed_literal(&binary.right, &right))
                        {
                            return Err("signed arithmetic requires i32 operands".into());
                        }
                        return Ok(Some("i32".into()));
                    }
                    if matches!(
                        binary.op,
                        syn::BinOp::Mul(_) | syn::BinOp::Div(_) | syn::BinOp::Rem(_)
                    ) {
                        return Err(
                            "multiplication, division, and remainder require i32 operands".into(),
                        );
                    }
                    if !left.as_deref().is_some_and(checked_arithmetic)
                        || !right.as_deref().is_some_and(checked_arithmetic)
                    {
                        return Err("arithmetic needs nonnegative numeric operands".into());
                    }
                    Ok(left)
                }
                syn::BinOp::AddAssign(_) => {
                    if !left.as_deref().is_some_and(checked_arithmetic)
                        || !right.as_deref().is_some_and(checked_arithmetic)
                    {
                        return Err("assignment needs nonnegative numeric operands".into());
                    }
                    let root = assignment_root(&binary.left)
                        .ok_or("assignment target is not an addressable binding")?;
                    if !locals.get(&root).is_some_and(|binding| binding.mutable) {
                        return Err(format!("assignment target {root} is immutable"));
                    }
                    Ok(None)
                }
                _ => Ok(Some("bool".into())),
            }
        }
        Expr::Field(field) => {
            let base = infer_expr_type(&field.base, locals, semantics)?;
            let Some(base) = base else {
                return Err("cannot resolve field base type".into());
            };
            let syn::Member::Named(member) = &field.member else {
                return Err("tuple field is outside the subset".into());
            };
            let owner = base.strip_prefix('&').unwrap_or(&base);
            semantics
                .fields
                .get(owner)
                .and_then(|fields| fields.get(&member.to_string()))
                .cloned()
                .map(Some)
                .ok_or_else(|| format!("unknown field {base}.{member}"))
        }
        Expr::Index(index) => {
            let base = infer_expr_type(&index.expr, locals, semantics)?;
            if infer_expr_type(&index.index, locals, semantics)?.as_deref() != Some("usize") {
                return Err("vector index must be usize".into());
            }
            base.as_deref()
                .and_then(|name| shared_vector_element(name, semantics))
                .map(Some)
                .ok_or_else(|| "indexing is supported only on shared vectors".into())
        }
        Expr::MethodCall(call) if crate::syntax::index_from_signed(call).is_some() => {
            let (value, fallback) = crate::syntax::index_from_signed(call).unwrap();
            if infer_expr_type(value, locals, semantics)?.as_deref() != Some("i32")
                || infer_expr_type(fallback, locals, semantics)?.as_deref() != Some("usize")
            {
                return Err("index conversion requires i32 and a usize fallback".into());
            }
            Ok(Some("usize".into()))
        }
        Expr::MethodCall(call) if crate::syntax::float_from_text(call).is_some() => {
            let (value, fallback) = crate::syntax::float_from_text(call).unwrap();
            if infer_expr_type(value, locals, semantics)?.as_deref() != Some("&str")
                || infer_expr_type(fallback, locals, semantics)?.as_deref() != Some("f64")
            {
                return Err("float text conversion requires &str and an f64 fallback".into());
            }
            Ok(Some("f64".into()))
        }
        Expr::MethodCall(call) if crate::syntax::character_from_codepoint(call).is_some() => {
            let (value, fallback) = crate::syntax::character_from_codepoint(call).unwrap();
            if infer_expr_type(value, locals, semantics)?.as_deref() != Some("i32")
                || infer_expr_type(fallback, locals, semantics)?.as_deref() != Some("char")
            {
                return Err("character construction requires i32 and a char fallback".into());
            }
            Ok(Some("char".into()))
        }
        Expr::MethodCall(call)
            if matches!(
                call.method.to_string().as_str(),
                "abs" | "sqrt"
            ) =>
        {
            if infer_expr_type(&call.receiver, locals, semantics)?.as_deref() != Some("f64") {
                return Err("float methods require f64".into());
            }
            Ok(Some("f64".into()))
        }
        Expr::MethodCall(call) if call.method == "len" => {
            let receiver = infer_expr_type(&call.receiver, locals, semantics)?;
            if receiver
                .as_deref()
                .and_then(|name| shared_vector_element(name, semantics))
                .is_none()
            {
                return Err("len() is supported only on shared vectors".into());
            }
            Ok(Some("usize".into()))
        }
        Expr::MethodCall(call)
            if call.method == "to_owned" || call.method == "as_str" || call.method == "clone" =>
        {
            let receiver = infer_expr_type(&call.receiver, locals, semantics)?
                .ok_or("method receiver has no type")?;
            if call.method == "to_owned" && receiver == "&str" {
                return Ok(Some("String".into()));
            }
            if call.method == "as_str" && receiver == "String" {
                return Ok(Some("&str".into()));
            }
            if call.method == "clone"
                && (receiver == "String" || semantics.clone.contains(&receiver))
            {
                return Ok(Some(receiver));
            }
            Err("owned text method requires a matching immutable value".into())
        }
        Expr::MethodCall(call) if call.method == "push" || call.method == "push_str" => {
            let receiver = infer_expr_type(&call.receiver, locals, semantics)?;
            let value = infer_expr_type(&call.args[0], locals, semantics)?;
            if (receiver.as_deref() == Some("String")
                || receiver.as_deref().is_some_and(|ty| ty.starts_with("Vec<")))
                && !matches!(&*call.receiver, Expr::Path(_))
            {
                return Err("builders require a local binding".into());
            }
            let expected = if receiver.as_deref() == Some("String") {
                Some(
                    if call.method == "push" {
                        "char"
                    } else {
                        "&str"
                    }
                    .to_owned(),
                )
            } else if call.method == "push" {
                receiver
                    .as_deref()
                    .and_then(|name| shared_vector_element(name, semantics))
            } else {
                None
            };
            if expected.is_none() || expected != value {
                return Err("push() requires a mutable vector and matching element".into());
            }
            let root = assignment_root(&call.receiver)
                .ok_or("push() receiver is not an addressable binding")?;
            if !locals.get(&root).is_some_and(|binding| binding.mutable) {
                return Err(format!("push() receiver {root} is immutable"));
            }
            Ok(None)
        }
        Expr::MethodCall(call) if call.method == "to_ascii_lowercase" => {
            if infer_expr_type(&call.receiver, locals, semantics)?.as_deref() != Some("char") {
                return Err("to_ascii_lowercase() is supported only on char".into());
            }
            Ok(Some("char".into()))
        }
        Expr::MethodCall(call) if call.method == "collect" => {
            let Expr::MethodCall(chars) = &*call.receiver else {
                unreachable!()
            };
            if !matches!(
                infer_expr_type(&chars.receiver, locals, semantics)?.as_deref(),
                Some("&str" | "String")
            ) {
                return Err("chars().collect() is supported only on &str".into());
            }
            Ok(Some("Vec<char>".into()))
        }
        Expr::Struct(structure) => {
            let name = path_name(&structure.path);
            let declared = semantics
                .fields
                .get(&name)
                .ok_or_else(|| format!("unknown struct {name}"))?;
            if structure.fields.len() != declared.len() {
                return Err(format!("struct {name} needs all declared fields"));
            }
            for field in &structure.fields {
                let actual = infer_expr_type(&field.expr, locals, semantics)?;
                let syn::Member::Named(member) = &field.member else {
                    unreachable!();
                };
                if declared.get(&member.to_string()).map(String::as_str) == Some("i64")
                    && actual.as_deref() != Some("i64")
                {
                    return Err("i64 fields require explicitly typed values".into());
                }
                if !declared.contains_key(&member.to_string()) {
                    return Err(format!("unknown field {name}.{member}"));
                }
            }
            Ok(Some(name))
        }
        Expr::Call(call) => {
            if let Expr::Path(path) = &*call.func {
                if path_name(&path.path) == "String::new" && call.args.is_empty() {
                    return Ok(Some("String".into()));
                }
                if path_name(&path.path) == "Vec::new" && call.args.is_empty() {
                    return Err("Vec::new() requires an explicitly typed Vec<usize> local".into());
                }
            }
            for argument in &call.args {
                infer_expr_type(argument, locals, semantics)?;
            }
            let Expr::Path(path) = &*call.func else {
                unreachable!()
            };
            if path.path.segments.len() == 1 {
                let name = path.path.segments[0].ident.to_string();
                let (parameters, result) = semantics
                    .functions
                    .get(&name)
                    .ok_or_else(|| format!("unknown function {name}"))?;
                if call.args.len() != parameters.len() {
                    return Err(format!("function {name} has the wrong argument count"));
                }
                for (argument, expected) in call.args.iter().zip(parameters) {
                    let actual = infer_expr_type(argument, locals, semantics)?
                        .ok_or("argument has no shared type")?;
                    let numeric_literal = matches!(
                        argument,
                        Expr::Lit(syn::ExprLit {
                            lit: syn::Lit::Int(_),
                            ..
                        })
                    );
                    if actual != *expected
                        && !(numeric_literal
                            && actual == "usize"
                            && matches!(expected.as_str(), "u32" | "i32"))
                    {
                        return Err(format!("function {name} argument type differs"));
                    }
                }
                return Ok(Some(result.clone()));
            }
            let name = path.path.segments[0].ident.to_string();
            let variant = path.path.segments[1].ident.to_string();
            if !matches!(
                semantics.variants.get(&(name.clone(), variant)),
                Some(Some(_))
            ) {
                return Err("call is not a declared enum constructor".into());
            }
            if semantics
                .variants
                .get(&(name.clone(), path.path.segments[1].ident.to_string()))
                .and_then(Clone::clone)
                .as_deref()
                == Some("i64")
                && infer_expr_type(&call.args[0], locals, semantics)?.as_deref() != Some("i64")
            {
                return Err("i64 payloads require explicitly typed values".into());
            }
            Ok(Some(name))
        }
        Expr::Assign(assign) => {
            let destination = infer_expr_type(&assign.left, locals, semantics)?
                .ok_or("assignment destination has no shared type")?;
            let target = if matches!(&*assign.left, Expr::Index(_)) {
                "element assignment"
            } else {
                "binding assignment"
            };
            crate::inferred::record(target, &destination, &assign.left);
            let source = infer_expr_type(&assign.right, locals, semantics)?
                .ok_or("assignment source has no shared type")?;
            match &*assign.left {
                Expr::Path(_)
                    if scalar(&destination)
                        || destination == "Vec<u8>"
                        || (semantics.clone.contains(&destination)
                            && (semantics.fields.contains_key(&destination)
                                || semantics
                                    .variants
                                    .keys()
                                    .any(|(name, _)| name == &destination))) => {}
                Expr::Index(_)
                    if destination == "usize"
                        || destination == "char"
                        || (semantics.fields.contains_key(&destination)
                            && (semantics.copy.contains(&destination) || semantics.clone.contains(&destination)))
                        || (semantics.clone.contains(&destination)
                            && semantics
                                .variants
                                .keys()
                                .any(|(owner, _)| owner == &destination)) => {}
                _ => return Err(
                    "assignment target must be a scalar, immutable value binding or vector element"
                        .into(),
                ),
            }
            if destination != source
                && !(matches!(
                    &*assign.right,
                    Expr::Lit(syn::ExprLit {
                        lit: syn::Lit::Int(_),
                        ..
                    })
                ) && matches!(destination.as_str(), "u32" | "i32"))
            {
                return Err("assignment source and destination types differ".into());
            }
            let root = assignment_root(&assign.left)
                .ok_or("assignment target is not an addressable binding")?;
            if !locals.get(&root).is_some_and(|binding| binding.mutable) {
                return Err(format!("assignment target {root} is immutable"));
            }
            Ok(None)
        }
        Expr::If(branch) => {
            check_if_methods(branch, locals, semantics)?;
            Ok(None)
        }
        Expr::While(loop_) => {
            infer_expr_type(&loop_.cond, locals, semantics)?;
            check_body_methods(&loop_.body, &mut locals.inner(), semantics)?;
            Ok(None)
        }
        Expr::Return(ret) => {
            if let Some(value) = &ret.expr {
                let actual = infer_expr_type(value, locals, semantics)?;
                if let Some(expected) = semantics.return_type.as_deref() {
                    if matches!(expected, "i64" | "f64") && actual.as_deref() != Some(expected) {
                        return Err(format!(
                            "{expected} returns require explicitly typed values"
                        ));
                    }
                }
            }
            Ok(None)
        }
        Expr::Break(_) => Ok(None),
        _ => Ok(None),
    }
}

fn check_body_methods(block: &syn::Block, locals: &mut Scope, semantics: &Semantics) -> Result<()> {
    for statement in &block.stmts {
        match statement {
            Stmt::Local(local) => {
                let (name, mutable) = pattern_ident(&local.pat)?;
                let initializer = &local.init.as_ref().unwrap().expr;
                if matches!(&**initializer, Expr::Reference(_)) {
                    return Err("borrowed references cannot be stored in locals".into());
                }
                let ty = if is_new_index_vector(initializer) {
                    let Pat::Type(typed) = &local.pat else {
                        return Err(
                            "Vec::new() requires an explicitly typed Vec<usize> local".into()
                        );
                    };
                    let vector_type = type_name(&typed.ty)?;
                    if shared_vector_element(&vector_type, semantics).is_none() {
                        return Err("Vec::new() requires a shared vector type".into());
                    }
                    vector_type
                } else {
                    let inferred = infer_expr_type(initializer, locals, semantics)?;
                    if let Pat::Type(typed) = &local.pat {
                        let declared = type_name(&typed.ty)?;
                        if matches!(declared.as_str(), "i64" | "f64")
                            && inferred.as_deref() != Some(declared.as_str())
                        {
                            return Err(format!(
                                "{declared} locals require explicitly typed values"
                            ));
                        }
                        declared
                    } else {
                        inferred.ok_or_else(|| format!("cannot infer type of {name}"))?
                    }
                };
                if ty.starts_with('&') && ty != "&str" {
                    return Err("borrowed structs cannot be stored in locals".into());
                }
                locals.insert(name, Binding { ty, mutable });
            }
            Stmt::Expr(value, _) => {
                infer_expr_type(value, locals, semantics)?;
            }
            _ => {}
        }
    }
    Ok(())
}

pub fn check_operations(file: &syn::File) -> Result<()> {
    let mut semantics = Semantics::default();
    collect_semantics(&file.items, &mut semantics)?;
    check_clone_types(&file.items, &semantics)?;
    let mut constants = Bindings::new();
    collect_constants(&file.items, &mut constants)?;
    check_operation_items(&file.items, &constants, &mut semantics)
}

// The declaration tables are additive per item, so tables collected from one set of linked
// files extend those cached from another without changing the result.
pub(crate) fn collect_semantics(items: &[Item], semantics: &mut Semantics) -> Result<()> {
    for item in items {
        crate::checked_item::enter(item);
        match item {
            Item::Struct(structure) => {
                let name = structure.ident.to_string();
                let traits = derives(&structure.attrs)?;
                if traits.contains("Clone") {
                    semantics.clone.insert(name.clone());
                }
                if traits.contains("Copy") {
                    semantics.copy.insert(name.clone());
                }
                if traits.contains("PartialEq") {
                    semantics.equality.insert(name.clone());
                }
                let Fields::Named(fields) = &structure.fields else {
                    unreachable!();
                };
                let mut types = BTreeMap::new();
                for field in &fields.named {
                    types.insert(
                        field.ident.as_ref().unwrap().to_string(),
                        type_name(&field.ty)?,
                    );
                }
                semantics.fields.insert(name, types);
            }
            Item::Enum(enumeration) => {
                let name = enumeration.ident.to_string();
                let traits = derives(&enumeration.attrs)?;
                if traits.contains("Clone") {
                    semantics.clone.insert(name.clone());
                }
                if traits.contains("Copy") {
                    semantics.copy.insert(name.clone());
                }
                if traits.contains("PartialEq") {
                    semantics.equality.insert(name.clone());
                }
                for variant in &enumeration.variants {
                    let payload = match &variant.fields {
                        Fields::Unit => None,
                        Fields::Unnamed(fields) => Some(type_name(&fields.unnamed[0].ty)?),
                        _ => unreachable!(),
                    };
                    semantics
                        .variants
                        .insert((name.clone(), variant.ident.to_string()), payload);
                }
            }
            Item::Fn(function) => {
                let parameters = function
                    .sig
                    .inputs
                    .iter()
                    .map(|input| match input {
                        FnArg::Typed(parameter) => type_name(&parameter.ty),
                        _ => Err("receiver is outside the subset".into()),
                    })
                    .collect::<Result<Vec<_>>>()?;
                let syn::ReturnType::Type(_, return_type) = &function.sig.output else {
                    return Err("explicit return type is required".into());
                };
                semantics.functions.insert(
                    function.sig.ident.to_string(),
                    (parameters, type_name(return_type)?),
                );
            }
            _ => {}
        }
    }
    crate::checked_item::leave();
    Ok(())
}

fn contains_vector(name: &str, semantics: &Semantics, visiting: &mut BTreeSet<String>) -> bool {
    if scalar(name) || semantics.copy.contains(name) {
        return false;
    }
    if name.starts_with("Vec<") {
        return true;
    }
    if !visiting.insert(name.to_string()) {
        return false;
    }
    let has = if let Some(fields) = semantics.fields.get(name) {
        fields.values().any(|field| contains_vector(field, semantics, visiting))
    } else {
        semantics.variants.iter().any(|((owner, _), payload)| {
            owner == name
                && payload
                    .as_ref()
                    .is_some_and(|ty| contains_vector(ty, semantics, visiting))
        })
    };
    visiting.remove(name);
    has
}

fn check_clone_types(items: &[Item], semantics: &Semantics) -> Result<()> {
    let mut exported_payloads = BTreeSet::new();
    let mut pending = items.iter().filter_map(|item| {
        let Item::Enum(enumeration) = item else { return None; };
        (matches!(enumeration.vis, syn::Visibility::Public(_))
            && semantics.clone.contains(&enumeration.ident.to_string()))
            .then(|| enumeration.ident.to_string())
    }).collect::<Vec<_>>();
    while let Some(name) = pending.pop() {
        let inner = name.strip_prefix("Vec<").and_then(|value| value.strip_suffix('>')).unwrap_or(&name).to_string();
        if !exported_payloads.insert(inner.clone()) { continue; }
        if let Some(fields) = semantics.fields.get(&inner) {
            pending.extend(fields.values().cloned());
        }
        pending.extend(semantics.variants.iter().filter_map(|((owner, _), payload)| {
            if owner == &inner { payload.clone() } else { None }
        }));
    }
    // Public adapters construct and read exported payloads, so every type they reach must be
    // public too; a private one would surface as a name callers cannot use.
    for item in items {
        crate::checked_item::enter(item);
        let (name, public) = match item {
            Item::Struct(structure) => (
                &structure.ident,
                matches!(structure.vis, syn::Visibility::Public(_))
                    && !structure.attrs.iter().any(doc_hidden),
            ),
            Item::Enum(enumeration) => (&enumeration.ident, matches!(enumeration.vis, syn::Visibility::Public(_))),
            _ => continue,
        };
        if !public && exported_payloads.contains(&name.to_string()) {
            return Err(format!("exported value payload reaches private type {name}"));
        }
    }
    crate::checked_item::leave();
    for name in &semantics.clone {
        let supported = |ty: &String| scalar(ty) || ty == "Vec<u8>" || semantics.copy.contains(ty);
        let owned_record = items.iter().any(|item| {
            let Item::Struct(structure) = item else { return false; };
            if structure.ident != name.as_str() { return false; }
            matches!(structure.vis, syn::Visibility::Inherited)
                || structure.attrs.iter().any(doc_hidden)
                || matches!(&structure.vis, syn::Visibility::Restricted(restricted)
                    if restricted.in_token.is_none() && restricted.path.is_ident("crate"))
                || ((exported_payloads.contains(name)
                    || !contains_vector(name, semantics, &mut BTreeSet::new()))
                    && structure.fields.iter().all(|field| matches!(field.vis, syn::Visibility::Public(_))))
        });
        if semantics.fields.get(name).is_some_and(|fields| {
            fields.values().any(|ty| {
                !supported(ty)
                    && !(owned_record
                        && (ty.starts_with("Vec<") || semantics.clone.contains(ty))
                        && shared_owned_payload(ty, &semantics, &mut BTreeMap::new(), 0))
            })
        }) || semantics.variants.iter().any(|((owner, _), payload)| {
            owner == name
                && payload.as_ref().is_some_and(|ty| {
                    !supported(ty)
                        && !(semantics.fields.contains_key(ty)
                            && semantics.clone.contains(ty)
                            && shared_owned_payload(ty, &semantics, &mut BTreeMap::new(), 0))
                })
        }) {
            return Err(format!(
                "Clone type {name} requires immutable scalar or Copy fields"
            ));
        }
    }
    Ok(())
}

pub(crate) fn collect_constants(items: &[Item], constants: &mut Bindings) -> Result<()> {
    for item in items {
        crate::checked_item::enter(item);
        if let Item::Const(value) = item {
            let ty = type_name(&value.ty)?;
            constants.insert(value.ident.to_string(), Binding { ty, mutable: false });
        }
    }
    crate::checked_item::leave();
    Ok(())
}

pub(crate) fn check_operation_items(
    items: &[Item],
    constants: &Bindings,
    semantics: &mut Semantics,
) -> Result<()> {
    let constants = Scope::over(constants);
    for item in items {
        crate::checked_item::enter(item);
        if let Item::Const(constant) = item {
            if let Type::Reference(reference) = &*constant.ty {
                if let Type::Slice(slice) = &*reference.elem {
                    let element = type_name(&slice.elem)?;
                    let Expr::Reference(reference) = &*constant.expr else {
                        unreachable!()
                    };
                    let Expr::Array(array) = &*reference.expr else {
                        unreachable!()
                    };
                    for value in &array.elems {
                        if element == "u16" {
                            let Expr::Lit(syn::ExprLit {
                                lit: syn::Lit::Int(number),
                                ..
                            }) = value
                            else {
                                return Err(
                                    "u16 table entries require unsigned decimal literals".into()
                                );
                            };
                            if !number.suffix().is_empty() || number.base10_parse::<u16>().is_err()
                            {
                                return Err("u16 table literal exceeds its element range".into());
                            }
                        }
                        let inferred = infer_expr_type(value, &constants, semantics)?;
                        let numeric_literal = matches!(value, Expr::Lit(syn::ExprLit { lit: syn::Lit::Int(number), .. }) if number.suffix().is_empty());
                        if inferred.as_deref() != Some(&element)
                            && !(matches!(element.as_str(), "i32" | "u16") && numeric_literal)
                        {
                            return Err("static table literal differs from its element type".into());
                        }
                    }
                }
            }
            let expected = type_name(&constant.ty)?;
            if matches!(expected.as_str(), "i64" | "f64")
                && infer_expr_type(&constant.expr, &constants, semantics)?.as_deref()
                    != Some(expected.as_str())
            {
                return Err(format!(
                    "{expected} constants require explicitly typed values"
                ));
            }
            if expected == "f64"
                && !matches!(
                    &*constant.expr,
                    Expr::Lit(syn::ExprLit {
                        lit: syn::Lit::Float(_),
                        ..
                    })
                )
                && !matches!(&*constant.expr, Expr::Unary(unary) if matches!(&*unary.expr, Expr::Lit(syn::ExprLit { lit: syn::Lit::Float(_), .. })))
            {
                return Err("f64 constants require literal values".into());
            }
        }
        if let Item::Fn(function) = item {
            let syn::ReturnType::Type(_, ty) = &function.sig.output else {
                unreachable!()
            };
            semantics.return_type = Some(type_name(ty)?);
            let mut locals = constants.inner();
            for parameter in &function.sig.inputs {
                let FnArg::Typed(parameter) = parameter else {
                    unreachable!()
                };
                let (name, mutable) = pattern_ident(&parameter.pat)?;
                if mutable && type_name(&parameter.ty)? == "Vec<u8>" {
                    return Err(format!(
                        "{name}: bytes are appended to through a local, not a parameter"
                    ));
                }
                locals.insert(
                    name,
                    Binding {
                        ty: type_name(&parameter.ty)?,
                        mutable,
                    },
                );
            }
            check_body_methods(&function.block, &mut locals, semantics)?;
            if let Some(expected) = semantics.return_type.as_deref() {
                if matches!(expected, "i64" | "f64") {
                    if let Some(Stmt::Expr(tail, None)) = function.block.stmts.last() {
                        if !matches!(tail, Expr::Return(_))
                            && infer_expr_type(tail, &locals, semantics)?.as_deref()
                                != Some(expected)
                        {
                            return Err(format!(
                                "{expected} returns require explicitly typed values"
                            ));
                        }
                    }
                }
            }
        }
    }
    crate::checked_item::leave();
    Ok(())
}
