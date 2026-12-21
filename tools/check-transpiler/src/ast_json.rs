use std::collections::BTreeSet;

use serde_json::{json, Value};
use syn::punctuated::Punctuated;
use syn::spanned::Spanned;
use syn::{BinOp, Expr, Fields, FnArg, Item, Pat, ReturnType, Stmt, Type, Visibility};

use crate::{
    facts::Facts,
    syntax,
    validate::{
        check_operation_items, check_operations, collect_constants, collect_semantics, doc_hidden,
        generated_item, inspect,
        path_name, pattern_ident, type_name, Result,
    },
};

fn derive_names(attrs: &[syn::Attribute]) -> Result<Vec<String>> {
    let mut names = Vec::new();
    for attribute in attrs {
        if doc_hidden(attribute) {
            continue;
        }
        let paths: Punctuated<syn::Path, syn::Token![,]> = attribute
            .parse_args_with(Punctuated::parse_terminated)
            .map_err(|error| error.to_string())?;
        names.extend(paths.iter().map(path_name));
    }
    Ok(names)
}

fn visibility(value: &Visibility) -> Result<&'static str> {
    match value {
        Visibility::Inherited => Ok("private"),
        Visibility::Public(_) => Ok("public"),
        _ => Err("restricted visibility is outside the AST contract".into()),
    }
}

// A function or struct marked for generated code has a crate-visible item's visibility: the mark
// only lets code outside the crate name it.
fn function_visibility(node: &syn::ItemFn) -> Result<&'static str> {
    let restricted = matches!(&node.vis, Visibility::Restricted(restricted)
        if restricted.in_token.is_none() && restricted.path.is_ident("crate"));
    if restricted || generated_item(&node.attrs, &node.vis)? {
        let name = node.sig.ident.to_string();
        if name.starts_with("sql__") || name.starts_with("evaluate_check") {
            return Err("SQL and CHECK entry points require public visibility".into());
        }
        return Ok("crate");
    }
    visibility(&node.vis)
}

fn record_visibility(node: &syn::ItemStruct) -> Result<&'static str> {
    let restricted = matches!(&node.vis, Visibility::Restricted(restricted)
        if restricted.in_token.is_none() && restricted.path.is_ident("crate"));
    if restricted || generated_item(&node.attrs, &node.vis)? {
        return Ok("crate");
    }
    visibility(&node.vis)
}

fn check_type(value: &Type, sets: &TypeSets) -> Result<()> {
    match value {
        Type::Reference(reference) if matches!(&*reference.elem, Type::Slice(_)) => {}
        Type::Reference(reference) => {
            let inner = type_name(&reference.elem)?;
            if inner != "str" && !sets.structs.contains(&inner) {
                return Err(
                    "only &str and declared struct references are in the AST contract".into(),
                );
            }
        }
        Type::Path(_) => {
            let name = type_name(value)?;
            if !matches!(
                name.as_str(),
                "usize"
                    | "u32"
                    | "i32"
                    | "i64"
                    | "f64"
                    | "bool"
                    | "char"
                    | "String"
                    | "Vec<char>"
                    | "Vec<usize>"
                    | "Vec<u8>"
            ) && !sets.declarations.contains(&name)
                && !name
                    .strip_prefix("Vec<")
                    .and_then(|element| element.strip_suffix('>'))
                    .is_some_and(|element| sets.vector_elements.contains(element))
            {
                return Err(format!("type {name} is outside the AST contract"));
            }
        }
        _ => return Err("type is outside the AST contract".into()),
    }
    Ok(())
}

fn reject_stored_struct_borrow(value: &Type) -> Result<()> {
    if let Type::Reference(reference) = value {
        if type_name(&reference.elem)? != "str" {
            return Err("struct borrows are supported only as function parameters".into());
        }
    }
    Ok(())
}

fn check_body_types(block: &syn::Block, sets: &TypeSets) -> Result<()> {
    for statement in &block.stmts {
        match statement {
            Stmt::Local(local) => {
                if let Pat::Type(typed) = &local.pat {
                    reject_stored_struct_borrow(&typed.ty)?;
                    check_type(&typed.ty, sets)?;
                }
            }
            Stmt::Expr(Expr::If(branch), _) => check_if_body_types(branch, sets)?,
            Stmt::Expr(Expr::While(loop_), _) => check_body_types(&loop_.body, sets)?,
            _ => {}
        }
    }
    Ok(())
}

fn check_if_body_types(branch: &syn::ExprIf, sets: &TypeSets) -> Result<()> {
    check_body_types(&branch.then_branch, sets)?;
    if let Some((_, alternate)) = &branch.else_branch {
        match &**alternate {
            Expr::Block(alternate) => check_body_types(&alternate.block, sets)?,
            Expr::If(alternate) => check_if_body_types(alternate, sets)?,
            _ => unreachable!(),
        }
    }
    Ok(())
}

#[derive(Default)]
pub(crate) struct TypeSets {
    pub(crate) declarations: BTreeSet<String>,
    pub(crate) structs: BTreeSet<String>,
    pub(crate) vector_elements: BTreeSet<String>,
}

pub(crate) fn collect_type_sets(items: &[Item], sets: &mut TypeSets) {
    let declarations = items
        .iter()
        .filter_map(|item| match item {
            Item::Struct(node) => Some(node.ident.to_string()),
            Item::Enum(node) => Some(node.ident.to_string()),
            _ => None,
        })
        .collect::<BTreeSet<_>>();
    let structs = items
        .iter()
        .filter_map(|item| match item {
            Item::Struct(node) => Some(node.ident.to_string()),
            _ => None,
        })
        .collect::<BTreeSet<_>>();
    let vector_elements = items
        .iter()
        .filter_map(|item| match item {
            Item::Struct(node)
                if derive_names(&node.attrs)
                    .is_ok_and(|traits| traits.iter().any(|trait_name| trait_name == "Copy" || trait_name == "Clone")) =>
            {
                Some(node.ident.to_string())
            }
            Item::Enum(node)
                if derive_names(&node.attrs)
                    .is_ok_and(|traits| traits.iter().any(|trait_name| trait_name == "Clone")) =>
            {
                Some(node.ident.to_string())
            }
            _ => None,
        })
        .collect::<BTreeSet<_>>();
    sets.declarations.extend(declarations);
    sets.structs.extend(structs);
    sets.vector_elements.extend(vector_elements);
}

fn check_types(file: &syn::File) -> Result<()> {
    let mut sets = TypeSets::default();
    collect_type_sets(&file.items, &mut sets);
    check_item_types(&file.items, &sets)
}

pub(crate) fn check_item_types(items: &[Item], sets: &TypeSets) -> Result<()> {
    for item in items {
        crate::checked_item::enter(item);
        match item {
            Item::Const(node) => {
                if !matches!(&*node.ty, Type::Reference(reference) if matches!(&*reference.elem, Type::Slice(_)))
                {
                    reject_stored_struct_borrow(&node.ty)?;
                }
                check_type(&node.ty, sets)?;
            }
            Item::Struct(node) => {
                let Fields::Named(fields) = &node.fields else {
                    unreachable!()
                };
                for field in &fields.named {
                    reject_stored_struct_borrow(&field.ty)?;
                    if type_name(&field.ty)? == "f64" {
                        return Err("f64 is limited to scalar calculations".into());
                    }
                    check_type(&field.ty, sets)?;
                }
            }
            Item::Enum(node) => {
                for variant in &node.variants {
                    if let Fields::Unnamed(fields) = &variant.fields {
                        reject_stored_struct_borrow(&fields.unnamed[0].ty)?;
                        if type_name(&fields.unnamed[0].ty)? == "f64" {
                            return Err("f64 is limited to scalar calculations".into());
                        }
                        check_type(&fields.unnamed[0].ty, sets)?;
                    }
                }
            }
            Item::Fn(node) => {
                for arg in &node.sig.inputs {
                    let FnArg::Typed(arg) = arg else {
                        unreachable!()
                    };
                    check_type(&arg.ty, sets)?;
                }
                let ReturnType::Type(_, output) = &node.sig.output else {
                    unreachable!()
                };
                if matches!(&**output, Type::Reference(_)) {
                    return Err("borrowed return types are outside the AST contract".into());
                }
                check_type(output, sets)?;
                check_body_types(&node.block, sets)?;
            }
            _ => unreachable!(),
        }
    }
    crate::checked_item::leave();
    Ok(())
}

thread_local! {
    static LOCATIONS: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

// Records source positions on serialized nodes while `f` runs, for tools that report findings
// by line. Translation never asks for them, so its AST is unchanged.
pub(crate) fn with_locations<T>(f: impl FnOnce() -> T) -> T {
    LOCATIONS.with(|locations| locations.set(true));
    let result = f();
    LOCATIONS.with(|locations| locations.set(false));
    result
}

fn located(mut value: Value, node: &impl Spanned) -> Result<Value> {
    if LOCATIONS.with(|locations| locations.get()) {
        let start = node.span().start();
        value["line"] = json!(start.line);
        value["column"] = json!(start.column + 1);
    }
    Ok(value)
}

fn segments(path: &syn::Path) -> Vec<String> {
    path.segments
        .iter()
        .map(|segment| segment.ident.to_string())
        .collect()
}

fn ty(value: &Type) -> Result<Value> {
    located(type_node(value)?, value)
}

fn type_node(value: &Type) -> Result<Value> {
    match value {
        Type::Slice(slice) => Ok(node!({ "kind": "slice", "inner": ty(&slice.elem)? })),
        Type::Reference(reference) => Ok(node!({
            "kind": "reference",
            "inner": ty(&reference.elem)?,
        })),
        Type::Path(path) => {
            let segment = &path.path.segments[0];
            if let syn::PathArguments::AngleBracketed(arguments) = &segment.arguments {
                match &arguments.args[0] {
                    syn::GenericArgument::Type(argument) => Ok(node!({
                        "kind": "path",
                        "segments": segments(&path.path),
                        "typeArguments": [ty(argument)?],
                    })),
                    syn::GenericArgument::Lifetime(_) => {
                        Ok(node!({ "kind": "path", "segments": segments(&path.path) }))
                    }
                    _ => Err("expected a type or lifetime argument".into()),
                }
            } else {
                Ok(node!({ "kind": "path", "segments": segments(&path.path) }))
            }
        }
        _ => Err("type is outside the AST contract".into()),
    }
}

fn integer(value: &syn::LitInt) -> Result<String> {
    let source = value.to_string();
    if !source.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(format!(
            "integer literal {source} must use unsuffixed decimal syntax"
        ));
    }
    let number = source
        .parse::<u32>()
        .map_err(|_| format!("integer literal {source} exceeds the shared numeric bound"))?;
    if number > i32::MAX as u32 {
        return Err(format!(
            "integer literal {source} exceeds the shared numeric bound"
        ));
    }
    Ok(number.to_string())
}

fn float_literal(value: &syn::LitFloat, negative: bool) -> Result<Value> {
    let source = value.to_string();
    let digits = source
        .strip_suffix("f64")
        .ok_or("float literals require an f64 suffix")?;
    if digits.contains('_') {
        return Err("f64 literals require decimal syntax".into());
    }
    let parsed = digits.parse::<f64>().map_err(|_| "invalid f64 literal")?;
    if !parsed.is_finite() {
        return Err("f64 literal is not finite".into());
    }
    let digits = if negative {
        format!("-{digits}")
    } else {
        digits.to_owned()
    };
    Ok(node!({"kind":"float", "digits":digits}))
}

fn int64_literal(value: &syn::LitInt, negative: bool) -> Result<Value> {
    let source = value.to_string();
    let digits = source
        .strip_suffix("i64")
        .ok_or("expected an i64 literal")?;
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err("i64 literal must use decimal syntax".into());
    }
    let magnitude = digits
        .parse::<u64>()
        .map_err(|_| "i64 literal is out of range")?;
    let limit = i64::MAX as u64 + u64::from(negative);
    if magnitude > limit {
        return Err("i64 literal is out of range".into());
    }
    let digits = if negative {
        format!("-{magnitude}")
    } else {
        magnitude.to_string()
    };
    Ok(node!({ "kind": "integer", "digits": digits, "integerType": "i64" }))
}

fn operator(value: &BinOp) -> Result<&'static str> {
    match value {
        BinOp::Add(_) => Ok("add"),
        BinOp::Sub(_) => Ok("subtract"),
        BinOp::Mul(_) => Ok("multiply"),
        BinOp::Div(_) => Ok("divide"),
        BinOp::Rem(_) => Ok("remainder"),
        BinOp::Lt(_) => Ok("less-than"),
        BinOp::Le(_) => Ok("less-or-equal"),
        BinOp::Gt(_) => Ok("greater-than"),
        BinOp::Ge(_) => Ok("greater-or-equal"),
        BinOp::Eq(_) => Ok("equal"),
        BinOp::Ne(_) => Ok("not-equal"),
        BinOp::And(_) => Ok("and"),
        BinOp::Or(_) => Ok("or"),
        BinOp::AddAssign(_) => Ok("add-assign"),
        _ => Err("binary operator is outside the AST contract".into()),
    }
}

fn if_expr(node: &syn::ExprIf) -> Result<Value> {
    if let Expr::Let(binding) = &*node.cond {
        if let Pat::Path(pattern) = &*binding.pat {
            let names = segments(&pattern.path);
            return Ok(
                node!({"kind":"if-let", "enumName":names[0].as_str(), "variant":names[1].as_str(), "payloadBinding":null, "source":expr(&binding.expr)?, "body":block(&node.then_branch)?}),
            );
        }
        let Pat::TupleStruct(pattern) = &*binding.pat else {
            return Err("if-let needs a payload enum variant".into());
        };
        let payload_binding = match &pattern.elems[0] {
            Pat::Ident(name) => Some(name.ident.to_string()),
            Pat::Wild(_) => None,
            _ => return Err("if-let payload must be an identifier or wildcard".into()),
        };
        let names = segments(&pattern.path);
        return Ok(node!({
            "kind": "if-let",
            "enumName": names[0].as_str(),
            "variant": names[1].as_str(),
            "payloadBinding": payload_binding,
            "source": expr(&binding.expr)?,
            "body": block(&node.then_branch)?,
        }));
    }
    let mut value = node!({
        "kind": "if",
        "condition": expr(&node.cond)?,
        "body": block(&node.then_branch)?,
    });
    if let Some((_, alternate)) = &node.else_branch {
        value["elseBody"] = match &**alternate {
            Expr::Block(alternate) => node!(block(&alternate.block)?),
            Expr::If(alternate) => node!([{
                "kind": "expression",
                "semicolon": false,
                "value": if_expr(alternate)?,
            }]),
            _ => unreachable!(),
        };
    }
    Ok(value)
}

fn expr(value: &Expr) -> Result<Value> {
    located(expr_node(value)?, value)
}

fn expr_node(value: &Expr) -> Result<Value> {
    if let Some((input, operation, _, _)) = crate::syntax::float_bits(value) {
        return Ok(node!({"kind":"float-bits","operation":operation,"value":expr(input)?}));
    }
    match value {
        Expr::Path(node) => Ok(node!({ "kind": "path", "segments": segments(&node.path) })),
        Expr::Lit(node) => match &node.lit {
            syn::Lit::Float(number) => float_literal(number, false),
            syn::Lit::Int(number) if number.suffix() == "i64" => int64_literal(number, false),
            syn::Lit::Int(number) => Ok(node!({ "kind": "integer", "digits": integer(number)? })),
            syn::Lit::Char(character) => {
                Ok(node!({ "kind": "character", "scalar": character.value().to_string() }))
            }
            syn::Lit::Bool(boolean) => Ok(node!({ "kind": "boolean", "state": boolean.value })),
            syn::Lit::Str(text) => Ok(node!({ "kind": "string", "text": text.value() })),
            _ => Err("literal is outside the AST contract".into()),
        },
        Expr::Paren(node) => Ok(node!({ "kind": "parenthesized", "inner": expr(&node.expr)? })),
        Expr::Group(node) => expr(&node.expr),
        Expr::Unary(node)
            if matches!(node.op, syn::UnOp::Neg(_))
                && matches!(&*node.expr, Expr::Lit(lit) if matches!(&lit.lit, syn::Lit::Float(_))) =>
        {
            let Expr::Lit(lit) = &*node.expr else {
                unreachable!()
            };
            let syn::Lit::Float(number) = &lit.lit else {
                unreachable!()
            };
            float_literal(number, true)
        }
        Expr::Unary(node)
            if matches!(node.op, syn::UnOp::Neg(_))
                && matches!(&*node.expr, Expr::Lit(lit) if matches!(&lit.lit, syn::Lit::Int(number) if number.suffix() == "i64")) =>
        {
            let Expr::Lit(lit) = &*node.expr else {
                unreachable!()
            };
            let syn::Lit::Int(number) = &lit.lit else {
                unreachable!()
            };
            int64_literal(number, true)
        }
        Expr::Unary(node) if matches!(node.op, syn::UnOp::Neg(_)) => Ok(node!({
            "kind": "unary",
            "operator": "negate",
            "value": expr(&node.expr)?,
        })),
        Expr::Reference(node) => Ok(node!({ "kind": "borrow", "value": expr(&node.expr)? })),
        Expr::Cast(node) => Ok(node!({
            "kind": "cast",
            "value": expr(&node.expr)?,
            "targetType": ty(&node.ty)?,
        })),
        Expr::Binary(node) => Ok(node!({
            "kind": "binary",
            "operator": operator(&node.op)?,
            "left": expr(&node.left)?,
            "right": expr(&node.right)?,
        })),
        Expr::Assign(node) => Ok(node!({
            "kind": "assign",
            "left": expr(&node.left)?,
            "right": expr(&node.right)?,
        })),
        Expr::Field(node) => {
            let syn::Member::Named(member) = &node.member else {
                return Err("tuple field is outside the AST contract".into());
            };
            Ok(node!({ "kind": "field", "base": expr(&node.base)?, "member": member.to_string() }))
        }
        Expr::Array(node) => Ok(
            node!({ "kind": "array", "elements": node.elems.iter().map(expr).collect::<Result<Vec<_>>>()? }),
        ),
        Expr::Index(node) => Ok(node!({
            "kind": "index",
            "base": expr(&node.expr)?,
            "index": expr(&node.index)?,
        })),
        Expr::MethodCall(node) if crate::syntax::index_from_signed(node).is_some() => {
            let (value, fallback) = crate::syntax::index_from_signed(node).unwrap();
            Ok(node!({"kind":"index-from-signed","value":expr(value)?,"fallback":expr(fallback)?}))
        }
        Expr::MethodCall(node) if crate::syntax::float_from_text(node).is_some() => {
            let (value, fallback) = crate::syntax::float_from_text(node).unwrap();
            Ok(node!({"kind":"float-from-text","value":expr(value)?,"fallback":expr(fallback)?}))
        }
        Expr::MethodCall(node) if crate::syntax::character_from_codepoint(node).is_some() => {
            let (value, fallback) = crate::syntax::character_from_codepoint(node).unwrap();
            Ok(
                node!({ "kind": "character-from-codepoint", "value": expr(value)?, "fallback": expr(fallback)? }),
            )
        }
        Expr::MethodCall(node) => {
            if node.method == "collect" {
                let Expr::MethodCall(chars) = &*node.receiver else {
                    return Err("collect receiver is outside the AST contract".into());
                };
                Ok(node!({
                    "kind": "method-call",
                    "receiver": {
                        "kind": "method-call",
                        "receiver": expr(&chars.receiver)?,
                        "method": "chars",
                        "arguments": [],
                    },
                    "method": "collect",
                    "arguments": [],
                }))
            } else {
                Ok(node!({
                    "kind": "method-call",
                    "receiver": expr(&node.receiver)?,
                    "method": node.method.to_string(),
                    "arguments": node.args.iter().map(expr).collect::<Result<Vec<_>>>()?,
                }))
            }
        }
        Expr::Struct(node) => {
            let fields = node
                .fields
                .iter()
                .map(|field| {
                    let syn::Member::Named(member) = &field.member else {
                        return Err("tuple field is outside the AST contract".into());
                    };
                    Ok(node!({ "name": member.to_string(), "value": expr(&field.expr)? }))
                })
                .collect::<Result<Vec<_>>>()?;
            Ok(node!({
                "kind": "struct-literal",
                "path": segments(&node.path),
                "fields": fields,
            }))
        }
        Expr::Call(node) => Ok(node!({
            "kind": "call",
            "callee": expr(&node.func)?,
            "arguments": node.args.iter().map(expr).collect::<Result<Vec<_>>>()?,
        })),
        Expr::If(node) => if_expr(node),
        Expr::While(node) => Ok(node!({
            "kind": "while",
            "condition": expr(&node.cond)?,
            "body": block(&node.body)?,
        })),
        Expr::Return(node) => Ok(node!({
            "kind": "return",
            "value": expr(node.expr.as_ref().ok_or("bare return is outside the AST contract")?)?,
        })),
        Expr::Break(_) => Ok(node!({ "kind": "break" })),
        _ => Err("expression is outside the AST contract".into()),
    }
}

fn block(value: &syn::Block) -> Result<Vec<Value>> {
    value
        .stmts
        .iter()
        .map(|statement| located(statement_node(statement)?, statement))
        .collect()
}

fn statement_node(statement: &Stmt) -> Result<Value> {
    match statement {
        Stmt::Local(local) => {
            let (name, mutable) = pattern_ident(&local.pat)?;
            let mut result = node!({
                "kind": "local",
                "binding": { "name": name, "mutable": mutable },
                "initializer": expr(&local.init.as_ref().ok_or("uninitialized local is outside the AST contract")?.expr)?,
            });
            if let Pat::Type(typed) = &local.pat {
                result["type"] = ty(&typed.ty)?;
            }
            Ok(result)
        }
        Stmt::Expr(expression, semi) => Ok(node!({
            "kind": "expression",
            "semicolon": semi.is_some(),
            "value": expr(expression)?,
        })),
        _ => Err("statement is outside the AST contract".into()),
    }
}

pub(crate) fn item(value: &Item) -> Result<Value> {
    located(item_node(value)?, value)
}

fn item_node(value: &Item) -> Result<Value> {
    match value {
        Item::Const(node) => Ok(node!({
            "kind": "constant",
            "visibility": visibility(&node.vis)?,
            "name": node.ident.to_string(),
            "type": ty(&node.ty)?,
            "value": expr(&node.expr)?,
        })),
        Item::Struct(node) => {
            let Fields::Named(named) = &node.fields else {
                return Err("struct fields are outside the AST contract".into());
            };
            let fields = named
                .named
                .iter()
                .map(|field| {
                    Ok(node!({
                        "visibility": visibility(&field.vis)?,
                        "name": field.ident.as_ref().ok_or("unnamed field")?.to_string(),
                        "type": ty(&field.ty)?,
                    }))
                })
                .collect::<Result<Vec<_>>>()?;
            Ok(node!({
                "kind": "struct",
                "visibility": record_visibility(node)?,
                "name": node.ident.to_string(),
                "derives": derive_names(&node.attrs)?,
                "fields": fields,
            }))
        }
        Item::Enum(node) => {
            let variants = node
                .variants
                .iter()
                .map(|variant| {
                    let mut value = node!({ "name": variant.ident.to_string() });
                    if let Fields::Unnamed(fields) = &variant.fields {
                        value["payload"] = ty(&fields.unnamed[0].ty)?;
                    }
                    Ok(value)
                })
                .collect::<Result<Vec<_>>>()?;
            Ok(node!({
                "kind": "enum",
                "visibility": visibility(&node.vis)?,
                "name": node.ident.to_string(),
                "derives": derive_names(&node.attrs)?,
                "variants": variants,
            }))
        }
        Item::Fn(node) => {
            let parameters = node
                .sig
                .inputs
                .iter()
                .map(|arg| {
                    let FnArg::Typed(arg) = arg else {
                        return Err("receiver is outside the AST contract".into());
                    };
                    let (name, mutable) = pattern_ident(&arg.pat)?;
                    Ok(node!({ "name": name, "mutable": mutable, "type": ty(&arg.ty)? }))
                })
                .collect::<Result<Vec<_>>>()?;
            let ReturnType::Type(_, output) = &node.sig.output else {
                return Err("explicit return type is required".into());
            };
            Ok(node!({
                "kind": "function",
                "visibility": function_visibility(node)?,
                "name": node.sig.ident.to_string(),
                "parameters": parameters,
                "returnType": ty(output)?,
                "body": block(&node.block)?,
            }))
        }
        _ => Err("item is outside the AST contract".into()),
    }
}

pub fn parse(source: &str) -> Result<String> {
    if source.trim_start().starts_with('{') {
        return crate::source_graph::parse(source);
    }
    let file = syn::parse_file(source).map_err(|error| error.to_string())?;
    validate_file(&file)?;
    let items = file.items.iter().map(item).collect::<Result<Vec<_>>>()?;
    serde_json::to_string(&node!({ "schemaVersion": 1, "items": items }))
        .map_err(|error| error.to_string())
}

pub(crate) fn validate_file(file: &syn::File) -> Result<()> {
    syntax::check(file)?;
    inspect(file)?;
    check_types(file)?;
    check_operations(file)
}

// Validates modules linked against an already validated graph. The modules may only add
// functions and constants: those checks need the cached tables alone, while checks of type
// declarations range over every type in the graph.
pub(crate) fn validate_against(file: &syn::File, facts: Facts) -> Result<()> {
    if let Some(declaration) = file.items.iter().find_map(|item| match item {
        Item::Struct(node) => Some(node.ident.to_string()),
        Item::Enum(node) => Some(node.ident.to_string()),
        _ => None,
    }) {
        return Err(format!(
            "{declaration}: modules linked against runtime facts cannot declare types"
        ));
    }
    syntax::check(file)?;
    inspect(file)?;
    let mut sets = facts.types;
    collect_type_sets(&file.items, &mut sets);
    check_item_types(&file.items, &sets)?;
    let mut semantics = facts.semantics;
    collect_semantics(&file.items, &mut semantics)?;
    let mut constants = facts.constants;
    collect_constants(&file.items, &mut constants)?;
    check_operation_items(&file.items, &constants, &mut semantics)
}

#[cfg(test)]
mod tests {
    use super::parse;

    mod smoke {
        include!("../transpiler_smoke.rs");
    }

    #[test]
    fn crate_visible_functions_retain_internal_transfer_visibility() {
        let parsed: serde_json::Value = serde_json::from_str(
            &parse("pub(crate) fn advance(value: i32) -> i32 { value + 1 }").unwrap(),
        )
        .unwrap();
        assert_eq!(parsed["items"][0]["visibility"], "crate");
        for source in [
            "pub(super) fn advance(value: i32) -> i32 { value }",
            "pub(self) fn advance(value: i32) -> i32 { value }",
            "pub(super) struct Cursor { value: i32 }",
            "pub(self) struct Cursor { value: i32 }",
            "pub(crate) fn evaluate_check(value: i32) -> i32 { value }",
            "pub(crate) fn sql__pg_catalog__probe(value: i32) -> i32 { value }",
        ] {
            assert!(parse(source).is_err(), "{source}");
        }
    }

    #[test]
    fn crate_visible_owned_records_retain_internal_visibility() {
        let source = "#[derive(Clone)] pub(crate) struct Cursor { characters: Vec<char> } pub(crate) fn make() -> Cursor { let characters: Vec<char> = Vec::new(); Cursor { characters } }";
        let parsed: serde_json::Value = serde_json::from_str(&parse(source).unwrap()).unwrap();
        assert_eq!(parsed["items"][0]["visibility"], "crate");
        assert_eq!(parsed["items"][0]["fields"][0]["visibility"], "private");
        assert!(parse(&source.replace("pub(crate) struct", "pub struct")).is_err());
        assert!(parse("pub(crate) enum Cursor { Empty }").is_err());
    }

    fn strip_locations(value: &mut serde_json::Value) {
        match value {
            serde_json::Value::Object(fields) => {
                fields.remove("line");
                fields.remove("column");
                fields.values_mut().for_each(strip_locations);
            }
            serde_json::Value::Array(items) => items.iter_mut().for_each(strip_locations),
            _ => {}
        }
    }

    #[test]
    fn items_marked_for_generated_code_translate_as_crate_visible_ones() {
        let crate_visible = "#[derive(Clone)] pub(crate) struct Cursor { characters: Vec<char> } pub(crate) fn make() -> Cursor { let characters: Vec<char> = Vec::new(); Cursor { characters } }";
        let marked = crate_visible
            .replace("pub(crate) struct", "#[doc(hidden)] pub struct")
            .replace("pub(crate) fn", "#[doc(hidden)] pub fn")
            .replace("#[derive(Clone)] #[doc(hidden)]", "#[doc(hidden)] #[derive(Clone)]");
        let items = |source: &str| {
            let parsed: serde_json::Value = serde_json::from_str(&parse(source).unwrap()).unwrap();
            let mut items = parsed["items"].clone();
            for item in items.as_array_mut().unwrap() {
                strip_locations(item);
            }
            items
        };
        assert_eq!(items(&marked), items(crate_visible));
        assert_eq!(items(&marked)[0]["visibility"], "crate");
        assert_eq!(items(&marked)[1]["visibility"], "crate");
        for source in [
            "#[doc(hidden)] fn advance(value: i32) -> i32 { value }",
            "#[doc(hidden)] pub(crate) fn advance(value: i32) -> i32 { value }",
            "#[doc(hidden)] struct Cursor { value: i32 }",
            "#[doc(hidden)] pub enum Cursor { Empty }",
            "#[doc(hidden)] pub const LIMIT: i32 = 1;",
            "#[doc(inline)] pub fn advance(value: i32) -> i32 { value }",
            "#[inline] pub fn advance(value: i32) -> i32 { value }",
            "#[doc(hidden)] pub fn evaluate_check(value: i32) -> i32 { value }",
            "#[doc(hidden)] pub fn sql__pg_catalog__probe(value: i32) -> i32 { value }",
        ] {
            assert!(parse(source).is_err(), "{source}");
        }
    }

    #[test]
    fn serializes_slice_without_losing_tail_or_mutability() {
        assert_eq!(smoke::stack_probe(3), 6);
        assert!(smoke::same_text(smoke::wrap_text("value"), "value"));
        assert!(smoke::same_wrapped_text(
            smoke::make_wrapped_text("value"),
            "value"
        ));
        assert!(smoke::echo_bool(true));
        assert_eq!(smoke::append_position(vec![2], 4), 2);
        assert_eq!(smoke::overwrite_position(vec![2], 0, 4), 4);
        assert!(
            smoke::span_stack(smoke::Span { start: 1, end: 2 })[0]
                == smoke::Span { start: 2, end: 2 }
        );
        assert!(
            smoke::span_stack_at(
                smoke::shift_span_stack(vec![smoke::Span { start: 1, end: 2 }], 0, 2),
                0,
            ) == smoke::Span { start: 3, end: 2 }
        );
        let value: serde_json::Value =
            serde_json::from_str(&parse(include_str!("../transpiler_smoke.rs")).unwrap()).unwrap();
        assert_eq!(value["schemaVersion"], 1);
        let shift = value["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["name"] == "shift_span")
            .unwrap();
        assert_eq!(shift["body"][0]["binding"]["mutable"], true);
        assert_eq!(shift["body"][3]["semicolon"], false);
        let choice = value["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["name"] == "choose_position")
            .unwrap();
        assert_eq!(
            choice["body"][1]["value"]["elseBody"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let stack = value["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["name"] == "stack_probe")
            .unwrap();
        assert_eq!(
            stack["body"][0]["type"]["typeArguments"][0]["segments"][0],
            "usize"
        );
        assert_eq!(stack["body"][1]["value"]["arguments"][0]["kind"], "path");
        assert_eq!(stack["body"][4]["value"]["kind"], "assign");
        let wrapped = value["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["name"] == "wrap_text")
            .unwrap();
        assert_eq!(wrapped["returnType"]["segments"][0], "BorrowedText");
        assert!(wrapped["returnType"].get("typeArguments").is_none());
        let destructured = value["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["name"] == "same_wrapped_text")
            .unwrap();
        assert_eq!(destructured["body"][0]["value"]["kind"], "if-let");
        assert_eq!(destructured["body"][0]["value"]["payloadBinding"], "text");
    }

    #[test]
    fn int64_literals_and_widening_preserve_exact_types() {
        for literal in [
            "0i64",
            "9007199254740993i64",
            "9223372036854775807i64",
            "-9223372036854775808i64",
        ] {
            let source = format!("pub fn f(value: i64) -> bool {{ value == {literal} }}");
            let tree: serde_json::Value = serde_json::from_str(&parse(&source).unwrap()).unwrap();
            let integer = &tree["items"][0]["body"][0]["value"]["right"];
            assert_eq!(integer["integerType"], "i64");
            assert_eq!(integer["digits"], literal.strip_suffix("i64").unwrap());
        }
        assert!(parse("pub fn f(value: i32) -> i64 { value as i64 }").is_ok());
        for source in [
            "pub fn f() -> i64 { 9223372036854775808i64 }",
            "pub fn f() -> i64 { -9223372036854775809i64 }",
            "pub fn f() -> i64 { 9_007_199_254_740_993i64 }",
            "pub fn f() -> i64 { 0xffi64 }",
            "pub fn f() -> i64 { 9007199254740993 }",
            "pub fn f(value: u32) -> i64 { value as i64 }",
            "pub fn f(value: i64) -> usize { value as usize }",
            "pub fn f(value: i64) -> bool { value == 0 }",
            "pub fn f(value: i64) -> i64 { value + 1 }",
            "pub fn f(value: i64) -> i64 { -value }",
            "pub fn f() -> i64 { 0 }",
            "pub fn f() -> i64 { return 0; }",
            "pub fn f() -> i64 { let result: i64 = 0; result }",
            "const ZERO: i64 = 0;",
            "enum Value { Number(i64) } pub fn f() -> Value { Value::Number(0) }",
            "struct Value { number: i64 } pub fn f() -> Value { Value { number: 0 } }",
        ] {
            assert!(parse(source).is_err(), "accepted {source}");
        }
    }

    #[test]
    fn rejects_nondecimal_literals() {
        assert!(parse("const X: usize = 0xff;").is_err());
    }

    #[test]
    fn character_literals_preserve_unicode_scalars() {
        let tree: serde_json::Value = serde_json::from_str(
            &parse("pub fn f(value: char) -> bool { value == '\\n' }").unwrap(),
        )
        .unwrap();
        assert_eq!(
            tree["items"][0]["body"][0]["value"]["right"]["kind"],
            "character"
        );
        assert_eq!(
            tree["items"][0]["body"][0]["value"]["right"]["scalar"],
            "\n"
        );
        assert!(parse("pub fn f(value: char) -> bool { value == '😀' }").is_ok());
    }

    #[test]
    fn string_literals_preserve_decoded_text() {
        let tree: serde_json::Value = serde_json::from_str(
            &parse(r#"pub fn f(value: &str) -> bool { value == "a\nb\"c\u{1f600}" }"#).unwrap(),
        )
        .unwrap();
        assert_eq!(
            tree["items"][0]["body"][0]["value"]["right"]["kind"],
            "string"
        );
        assert_eq!(
            tree["items"][0]["body"][0]["value"]["right"]["text"],
            "a\nb\"c😀"
        );
        assert!(parse(r#"pub fn f(value: &str) -> bool { value == r"housed" }"#).is_ok());
        assert!(parse(r#"pub fn f(value: &str) -> bool { value == "" }"#).is_ok());
        assert!(parse(r#"pub fn f() -> bool { b"a" == b"a" }"#).is_err());
        assert!(parse(r#"pub fn f() -> bool { c"a" == c"a" }"#).is_err());
    }

    #[test]
    fn char_codepoint_cast_has_one_lowering() {
        let tree: serde_json::Value =
            serde_json::from_str(&parse("pub fn f(value: char) -> u32 { value as u32 }").unwrap())
                .unwrap();
        assert_eq!(tree["items"][0]["body"][0]["value"]["kind"], "cast");
        assert_eq!(
            tree["items"][0]["body"][0]["value"]["targetType"]["segments"],
            serde_json::json!(["u32"])
        );
        assert!(parse("pub fn f(value: usize) -> u32 { value as u32 }").is_err());
        assert!(parse("pub fn f(value: char) -> usize { value as usize }").is_err());
        assert!(parse("pub fn f(value: u32) -> usize { value as usize }").is_ok());
        assert!(parse("pub fn f(value: i32) -> usize { value as usize }").is_err());
    }

    #[test]
    fn boolean_literals_keep_their_value() {
        let tree: serde_json::Value =
            serde_json::from_str(&parse("pub fn f() -> bool { false }").unwrap()).unwrap();
        assert_eq!(tree["items"][0]["body"][0]["value"]["kind"], "boolean");
        assert_eq!(tree["items"][0]["body"][0]["value"]["state"], false);
    }

    #[test]
    fn static_lookup_tables_accept_literal_slices_only() {
        let document: serde_json::Value = serde_json::from_str(&parse("const A: &[i64] = &[-2i64, 3i64]; const B: &[i32] = &[-1, 2]; const C: &[usize] = &[0, 1]; const N: &[&str] = &[\"UTC\"]; pub fn f(index: usize) -> i64 { A[index] }").unwrap()).unwrap();
        assert_eq!(document["items"][0]["type"]["inner"]["kind"], "slice");
        assert_eq!(document["items"][0]["value"]["value"]["kind"], "array");
        for source in [
            "pub const A: &[i32] = &[1];",
            "const A: &[i64] = &[1];",
            "const A: &[i32] = &[1i64];",
            "const A: &[usize] = &[-1];",
            "const A: &[bool] = &[true];",
            "const A: &[i32] = &[1 + 2];",
            "const A: &[i32] = &[-(-1)];",
            "const A: &[i32] = &[1; 2];",
            "const A: &mut [i32] = &mut [1];",
            "pub fn f(a: &[i32]) -> i32 { a[0] }",
            "pub fn f() -> i32 { let a = &[1]; a[0] }",
            "const A: &[i32] = &[1]; pub fn f() -> i32 { A[0] = 2; A[0] }",
            "const A: &[usize] = &[1]; pub fn f() -> usize { let mut a = A; a[0] = 2; a[0] }",
        ] {
            assert!(parse(source).is_err(), "accepted {source}");
        }
    }

    #[test]
    fn bigint_narrowing_preserves_i64_to_i32_contract() {
        let tree: serde_json::Value =
            serde_json::from_str(&parse("pub fn f(value: i64) -> i32 { value as i32 }").unwrap())
                .unwrap();
        assert_eq!(tree["items"][0]["body"][0]["value"]["kind"], "cast");
        for source in [
            "pub fn f(value: i32) -> i32 { value as i32 }",
            "pub fn f(value: u32) -> i32 { value as i32 }",
            "pub fn f(value: u16) -> i32 { value as i32 }",
            "pub fn f(value: i64) -> i16 { value as i16 }",
        ] {
            assert!(parse(source).is_err(), "accepted {source}");
        }
    }

    #[test]
    fn compact_table_indexes_widen_without_narrowing_or_arithmetic() {
        let tree: serde_json::Value = serde_json::from_str(&parse("const IDS: &[u16] = &[0, 32768, 65535]; pub fn f(index: usize) -> usize { let id = IDS[index]; id as usize }").unwrap()).unwrap();
        assert_eq!(
            tree["items"][0]["type"]["inner"]["inner"]["segments"],
            serde_json::json!(["u16"])
        );
        for source in [
            "const IDS: &[u16] = &[65536];",
            "const IDS: &[u16] = &[-1];",
            "const IDS: &[u16] = &[1u16];",
            "const IDS: &[u16] = &[1i64];",
            "pub const IDS: &[u16] = &[0];",
            "const IDS: &[u16] = &[0]; pub fn f() -> usize { let id = IDS[0]; id + 1 }",
            "const IDS: &[u16] = &[0]; pub fn f() -> i64 { IDS[0] as i64 }",
            "pub fn f(value: usize) -> usize { let id = value as u16; id as usize }",
            "pub fn f(value: u16) -> usize { value as usize }",
            "pub fn f() -> u16 { 0 }",
            "struct Index { value: u16 }",
        ] {
            assert!(parse(source).is_err(), "accepted {source}");
        }
    }

    #[test]
    fn char_codepoint_cast_maps_unsigned_and_signed_integers() {
        for target in ["u32", "i32"] {
            let tree: serde_json::Value = serde_json::from_str(
                &parse(&format!(
                    "pub fn f(value: char) -> {target} {{ value as {target} }}"
                ))
                .unwrap(),
            )
            .unwrap();
            assert_eq!(tree["items"][0]["body"][0]["value"]["kind"], "cast");
            assert_eq!(
                tree["items"][0]["body"][0]["value"]["targetType"]["segments"],
                serde_json::json!([target])
            );
        }
        assert!(parse("pub fn f(value: usize) -> u32 { value as u32 }").is_err());
        assert!(parse("pub fn f(value: char) -> usize { value as usize }").is_err());
        assert!(parse("pub fn f(value: char) -> i64 { value as i64 }").is_err());
        assert!(parse("pub fn f(value: i32) -> char { value as char }").is_err());
        assert!(parse("pub fn f(value: u32) -> usize { value as usize }").is_ok());
        assert!(parse("pub fn f(value: i32) -> usize { value as usize }").is_err());
    }

    #[test]
    fn constructs_characters_with_a_closed_option_fallback() {
        let tree: serde_json::Value = serde_json::from_str(&parse(
            "pub fn f(value: i32, fallback: char) -> char { char::from_u32(value as u32).unwrap_or(fallback) }"
        ).unwrap()).unwrap();
        assert_eq!(
            tree["items"][0]["body"][0]["value"]["kind"],
            "character-from-codepoint"
        );
        assert_eq!(
            tree["items"][0]["body"][0]["value"]["value"]["segments"],
            serde_json::json!(["value"])
        );
        for source in [
            "pub fn f(value: u32) -> char { char::from_u32(value as u32).unwrap_or('x') }",
            "pub fn f(value: i64) -> char { char::from_u32(value as u32).unwrap_or('x') }",
            "pub fn f(value: i32) -> char { char::from_u32(value as u32).unwrap_or(true) }",
            "pub fn f(value: i32) -> char { char::from_u32(value as u32).unwrap_or() }",
            "pub fn f(value: i32) -> char { char::from_u32(value as u32).unwrap() }",
            "pub fn f(value: i32) -> u32 { value as u32 }",
            "pub fn f(value: u32) -> char { char::from_u32(value).unwrap_or('x') }",
            "pub fn f(value: i32) -> Option<char> { char::from_u32(value as u32) }",
            "pub fn f(value: i32) -> char { char::from_u32(value as u32).unwrap_or('x', 'y') }",
            "pub fn f(value: i32) -> char { Other::from_u32(value as u32).unwrap_or('x') }",
        ] {
            assert!(parse(source).is_err(), "accepted {source}");
        }
    }

    #[test]
    fn rejects_types_without_target_mappings() {
        assert!(parse("pub fn f(value: Vec<i32>) -> i32 { 1 }").is_err());
        assert!(parse("pub fn f(value: &char) -> bool { 1 == 1 }").is_err());
        assert!(parse("pub fn f(value: i32<'static>) -> bool { true }").is_err());
    }

    #[test]
    fn if_let_requires_matching_payload_enum() {
        let declaration = "enum Maybe { Empty, Number(i32) }";
        assert!(parse(&format!(
            "{declaration} pub fn f(value: Maybe) -> bool {{ if let Maybe::Empty(x) = value {{ return true; }} false }}"
        ))
        .is_err());
        assert!(parse(&format!(
            "{declaration} pub fn f(value: Maybe) -> bool {{ if let Other::Number(x) = value {{ return true; }} false }}"
        ))
        .is_err());
        assert!(parse(&format!(
            "{declaration} pub fn f(value: Maybe) -> bool {{ if let Maybe::Number(x) = value {{ return x > 0; }} false }}"
        ))
        .is_ok());
        assert!(parse(&format!(
            "{declaration} pub fn f(value: Maybe) -> bool {{ if let Maybe::Number(value) = value {{ return true; }} false }}"
        ))
        .is_err());
        assert!(parse(
            "enum Words { Value(Vec<char>) } pub fn f(value: Words) -> bool { if let Words::Value(chars) = value { return chars.len() > 0; } false }"
        )
        .is_ok());
    }

    #[test]
    fn if_let_wildcard_checks_the_variant_without_binding_a_payload() {
        let source = "enum Maybe { Empty, Number(i32) } pub fn f(value: Maybe) -> bool { if let Maybe::Number(_) = value { return true; } false }";
        let document: serde_json::Value = serde_json::from_str(&parse(source).unwrap()).unwrap();
        let pattern = &document["items"][1]["body"][0]["value"];
        assert_eq!(pattern["kind"], "if-let");
        assert!(pattern.get("payloadBinding").unwrap().is_null());
        for pattern in [
            "Empty(_)",
            "Number(_, _)",
            "Number(..)",
            "Number(ref ignored)",
            "Number(mut ignored)",
        ] {
            assert!(parse(&source.replace("Number(_)", pattern)).is_err());
        }
    }

    #[test]
    fn immutable_struct_borrows_have_a_narrow_boundary() {
        let record = "struct State { position: usize }";
        let accepted = format!(
            "{record} fn read(value: &State) -> usize {{ value.position }} pub fn f(value: State) -> usize {{ read(&value) }}"
        );
        let tree: serde_json::Value = serde_json::from_str(&parse(&accepted).unwrap()).unwrap();
        assert_eq!(
            tree["items"][2]["body"][0]["value"]["arguments"][0]["kind"],
            "borrow"
        );
        assert!(parse(&format!(
            "{record} pub fn f(value: &mut State) -> usize {{ value.position }}"
        ))
        .is_err());
        assert!(parse(&format!(
            "{record} pub fn f(value: &State) -> &State {{ value }}"
        ))
        .is_err());
        assert!(parse(&format!("{record} pub fn f(value: State) -> usize {{ let borrowed = &value; borrowed.position }}")).is_err());
        assert!(parse(&format!("{record} pub fn f(value: State) -> usize {{ let borrowed: &State = &value; borrowed.position }}")).is_err());
        assert!(parse("pub fn f(value: &Vec<usize>) -> usize { value.len() }").is_err());
        assert!(parse("enum State { Ready } pub fn f(value: &State) -> bool { true }").is_err());
    }

    #[test]
    fn rejects_string_length_with_different_target_units() {
        assert!(parse("pub fn f(value: &str) -> usize { value.len() }").is_err());
    }

    #[test]
    fn checks_else_branches_against_the_same_operation_rules() {
        assert!(parse("pub fn f(value: &str, flag: bool) -> usize { if flag { return 1; } else { let length = value.len(); return length; } }").is_err());
        assert!(parse("pub fn f(value: &str, first: bool, second: bool) -> usize { if first { return 1; } else if second { let length = value.len(); return length; } else { return 3; } }").is_err());
    }

    #[test]
    fn ascii_lowercase_requires_a_character() {
        assert!(parse("pub fn f(value: char) -> char { value.to_ascii_lowercase() }").is_ok());
        assert!(parse("pub fn f(value: &str) -> &str { value.to_ascii_lowercase() }").is_err());
    }

    #[test]
    fn bytes_are_appended_through_a_local_and_never_written_in_place() {
        for source in [
            "pub fn f(a: Vec<u8>, b: Vec<u8>) -> bool { a == b }",
            "pub fn f(a: &[u8], b: &[u8]) -> bool { a != b }",
            "pub fn f(a: &[u8], at: usize) -> i32 { a[at] as i32 }",
            "pub fn f(a: &[u8], at: usize) -> usize { a[at] as usize + a.len() }",
            "pub fn f(a: i32) -> Vec<u8> { let mut out: Vec<u8> = Vec::new(); out.push(a as u8); out }",
            "pub fn f(a: Vec<u8>, b: usize) -> Vec<u8> { let mut out = a; out.push(b as u8); out }",
            "fn g(a: &[u8]) -> usize { a.len() } pub fn f(a: Vec<u8>) -> usize { g(&a) }",
            "fn g(a: Vec<u8>) -> Vec<u8> { a } pub fn f(a: Vec<u8>) -> Vec<u8> { let mut out: Vec<u8> = Vec::new(); out = g(a); out }",
            "#[derive(Clone, PartialEq)] pub enum Bytes { Null, Value(Vec<u8>) } pub fn f(a: Bytes, b: Bytes) -> bool { a == b }",
        ] {
            assert!(parse(source).is_ok(), "{source}");
        }
        for source in [
            "pub fn f(a: Vec<u8>) -> Vec<u8> { let mut out = a; out[0] = 1 as u8; out }",
            "pub fn f(mut a: Vec<u8>) -> Vec<u8> { a.push(1 as u8); a }",
            "pub fn f(a: &[u8], b: &[u8]) -> bool { a < b }",
            "pub fn f(a: i64) -> Vec<u8> { let mut out: Vec<u8> = Vec::new(); out.push(a as u8); out }",
            "pub fn f(a: &[u8]) -> i64 { a[0] as i64 }",
            "pub fn f(a: &mut [u8]) -> usize { a.len() }",
        ] {
            assert!(parse(source).is_err(), "{source}");
        }
    }

    #[test]
    fn rejects_comparisons_without_shared_value_semantics() {
        assert!(parse("pub fn f(a: Vec<char>, b: Vec<char>) -> bool { a == b }").is_err());
        assert!(parse("pub fn f(a: char, b: char) -> bool { a < b }").is_err());
        assert!(parse("pub fn f(a: &str, b: &str) -> bool { a < b }").is_err());
    }

    #[test]
    fn rejects_unknown_enum_constructors() {
        let declarations = "enum Outcome { Found(usize), NoMatch }";
        assert!(parse(&format!(
            "{declarations} pub fn f() -> Outcome {{ Outcome::Other(1) }}"
        ))
        .is_err());
        assert!(parse(&format!(
            "{declarations} pub fn f() -> Outcome {{ Outcome::NoMatch(1) }}"
        ))
        .is_err());
    }

    #[test]
    fn direct_calls_need_declared_functions_and_matching_arguments() {
        assert!(parse("pub fn f() -> usize { missing() }").is_err());
        assert!(
            parse("pub fn f(value: usize) -> usize { value } pub fn g() -> usize { f() }").is_err()
        );
        assert!(
            parse("pub fn f(value: bool) -> bool { value } pub fn g() -> bool { f(1) }").is_err()
        );
        assert!(
            parse("pub fn f(value: usize) -> usize { value } pub fn g() -> usize { f(1) }").is_ok()
        );
    }

    #[test]
    fn rejects_mutation_through_immutable_bindings() {
        let span = "struct Span { start: usize }";
        assert!(parse(&format!(
            "{span} pub fn f(value: Span) -> Span {{ value.start += 1; value }}"
        ))
        .is_err());
        assert!(parse(&format!(
            "{span} pub fn f(value: Span) -> Span {{ let copy = value; copy.start += 1; copy }}"
        ))
        .is_err());
    }

    #[test]
    fn copy_enum_bindings_can_be_reassigned() {
        let function = "pub fn f(value: Mode) -> Mode { let mut selected = value; selected = Mode::Stop; selected }";
        assert!(parse(&format!(
            "#[derive(Clone, Copy)] enum Mode {{ Run, Stop }} {function}"
        ))
        .is_ok());
        assert!(parse(&format!("enum Mode {{ Run, Stop }} {function}")).is_err());
        assert!(parse(&format!(
            "#[derive(Clone, Copy)] enum Mode {{ Run, Stop }} {}",
            function.replace("let mut selected", "let selected")
        ))
        .is_err());
    }

    #[test]
    fn state_operations_require_mutable_index_vectors() {
        for source in [
            "pub fn f() -> usize { let positions: Vec<usize> = Vec::new(); positions.push(1); positions.len() }",
            "pub fn f() -> usize { let positions: Vec<usize> = Vec::new(); positions[0] = 1; positions.len() }",
            "pub fn f() -> Vec<usize> { Vec::new() }",
            "pub fn f() -> usize { let mut positions = Vec::new(); positions.push(1); positions.len() }",
            "pub fn f() -> usize { let mut positions: Vec<usize> = Vec::new(); positions.push(false); positions.len() }",
            "pub fn f() -> usize { let mut positions: Vec<usize> = Vec::new(); positions[false] = 1; positions.len() }",
            "pub fn f() -> usize { let mut positions: Vec<usize> = Vec::new(); positions[0] = false; positions.len() }",
            "pub fn f() -> usize { let mut positions: Vec<usize> = Vec::new(); positions = Vec::new(); positions.len() }",
            "pub fn f() -> usize { let characters: Vec<char> = Vec::new(); characters.push('a'); characters.len() }",
            "pub fn f() -> usize { let mut characters: Vec<char> = Vec::new(); characters.push(1); characters.len() }",
            "pub fn f() -> usize { let mut characters: Vec<char> = Vec::new(); characters[0] = 1; characters.len() }",
        ] {
            assert!(parse(source).is_err(), "accepted: {source}");
        }
        assert!(parse("pub fn f() -> usize { let mut characters: Vec<char> = Vec::new(); characters.push('a'); characters.len() }").is_ok());
    }

    #[test]
    fn struct_vectors_require_copy_records_and_matching_elements() {
        let record = "#[derive(Clone, Copy)] struct State { position: usize }";
        assert!(parse(&format!(
            "{record} pub fn f() -> usize {{ let mut states: Vec<State> = Vec::new(); states.push(State {{ position: 1 }}); states[0] = State {{ position: 2 }}; states[0].position }}"
        ))
        .is_ok());
        assert!(parse(
            "struct State { position: usize } pub fn f(states: Vec<State>) -> usize { states.len() }"
        )
        .is_err());
        assert!(parse(&format!(
            "{record} pub fn f() -> usize {{ let mut states: Vec<State> = Vec::new(); states.push(1); states.len() }}"
        ))
        .is_err());
        assert!(parse(&format!(
            "{record} pub fn f() -> usize {{ let states: Vec<State> = Vec::new(); states.len() }}"
        ))
        .is_ok());
    }

    #[test]
    fn signed_arithmetic_has_an_explicit_boundary() {
        assert!(parse("pub fn f(value: i32) -> i32 { value + 1 }").is_ok());
        assert!(parse("pub fn f(value: i32) -> i32 { -value }").is_ok());
        assert!(parse("pub fn f(value: usize) -> usize { -value }").is_err());
        assert!(parse("pub fn f(left: i32, right: u32) -> i32 { left + right }").is_err());
        assert!(parse("const TOO_LARGE: usize = 2147483648;").is_err());
    }

    #[test]
    fn calendar_arithmetic_rejects_unsigned_and_mixed_operands() {
        for operator in ["*", "/", "%"] {
            assert!(parse(&format!(
                "pub fn f(left: i32, right: i32) -> i32 {{ left {operator} right }}"
            ))
            .is_ok());
            assert!(parse(&format!(
                "pub fn f(value: i32) -> i32 {{ value {operator} 100 }}"
            ))
            .is_ok());
            assert!(parse(&format!(
                "pub fn f(left: i32, right: u32) -> i32 {{ left {operator} right }}"
            ))
            .is_err());
            assert!(parse(&format!(
                "pub fn f(left: usize, right: usize) -> usize {{ left {operator} right }}"
            ))
            .is_err());
            assert!(parse(&format!(
                "pub fn f(left: i64, right: i64) -> i64 {{ left {operator} right }}"
            ))
            .is_ok());
        }
    }

    #[test]
    fn timestamp_arithmetic_requires_explicit_int8_operands() {
        for operator in ["+", "-", "*", "/", "%"] {
            assert!(parse(&format!(
                "pub fn f(left: i64, right: i64) -> i64 {{ left {operator} right }}"
            ))
            .is_ok());
            for ty in ["i32", "u32", "usize"] {
                assert!(parse(&format!(
                    "pub fn f(left: i64, right: {ty}) -> i64 {{ left {operator} right }}"
                ))
                .is_err());
            }
            assert!(parse(&format!(
                "pub fn f(left: i64) -> i64 {{ left {operator} 1 }}"
            ))
            .is_err());
        }
        assert!(parse("pub fn f(left: i64) -> i64 { -left }").is_err());
    }

    #[test]
    fn rust_source_matches_transpiler_smoke() {
        let span = smoke::Span { start: 1, end: 3 };
        let shifted = smoke::shift_span(span, 2);
        assert!(smoke::same_span(shifted, smoke::Span { start: 3, end: 5 }));
        assert_eq!(span.start, 1);
        assert_eq!(span.end, 3);
        assert!(smoke::same_span(
            smoke::shift_parameter(span, 2),
            smoke::Span { start: 3, end: 3 }
        ));
        let snapshot = smoke::snapshot_before_shift(span, 2);
        assert!(smoke::same_span(
            snapshot.before,
            smoke::Span { start: 1, end: 3 }
        ));
        assert!(smoke::same_span(
            snapshot.after,
            smoke::Span { start: 3, end: 3 }
        ));
        assert_eq!(smoke::echo_chars(vec!['a']), vec!['a']);
        assert_eq!(
            smoke::echo_bag(smoke::CharBag {
                characters: vec!['a'],
            })
            .characters,
            vec!['a']
        );
        assert_eq!(smoke::char_at(vec!['a'], 0), 'a');
        assert_eq!(smoke::forwarded_chars(vec!['a']), vec!['a']);
        assert_eq!(smoke::char_stack('😀'), vec!['b']);
        assert!(smoke::same_span(
            smoke::forwarded_span(span, 2),
            smoke::Span { start: 3, end: 5 }
        ));
        assert_eq!(smoke::add_positions(2, 3), 5);
        assert_eq!(smoke::subtract_positions(5, 3), 2);
        assert!(smoke::is_before_first(-1));
        assert_eq!(smoke::char_count("😀"), 1);
        assert_eq!(smoke::char_codepoint('😀'), 128512);
        assert!(smoke::matches_literal("a\"b\\c\n\u{1f600}\0"));
        assert!(!smoke::matches_literal("housed"));
        assert!(smoke::matches_empty(""));
        assert!(!smoke::matches_empty("a"));
        assert_eq!(smoke::index_from_codepoint('😀'), 128512);
        assert_eq!(smoke::index_from_u32(2147483647), 2147483647);
        assert_eq!(smoke::choose_position(2, 3), 2);
        assert_eq!(smoke::choose_position(4, 3), 3);
        assert_eq!(smoke::choose_with_returns(2, 3), 2);
        assert_eq!(smoke::choose_with_returns(4, 3), 3);
        assert_eq!(smoke::classify_position(2, 3), 1);
        assert_eq!(smoke::classify_position(3, 3), 2);
        assert_eq!(smoke::classify_position(4, 3), 3);
        assert!(smoke::below_default_limit(2));
        assert!(!smoke::below_default_limit(3));
        assert_eq!(
            smoke::named_position(smoke::NamedSpan { from_position: 2 }),
            2
        );
    }
}

#[cfg(test)]
mod f64_tests {
    use super::parse;
    #[test]
    fn permits_precision_estimate_primitives() {
        let source = "const FACTOR: f64 = 2.302585092994046f64; pub fn weight(digits: i32, exponent: i32) -> i32 { let first = digits as f64; let second = exponent as f64; let estimate = first + second * FACTOR; estimate.abs().sqrt() as i32 }";
        assert!(parse(source).is_ok());
        for source in [
            "pub fn f(value:f64)->f64 { value.ln() }",
            "pub fn f(value:f64)->f64 { value.log10() }",
        ] {
            assert!(parse(source).is_err(), "{source}");
        }
        for source in [
            "pub fn f(value: f64) -> f64 { -value }",
            "pub fn f() -> f64 { -0.0f64 }",
            "pub fn f(a:f64,b:f64)->f64 { (a+b)/(a-b)*b }",
            "pub fn f(a:f64,b:f64)->bool {a < b || a == b}",
        ] {
            assert!(parse(source).is_ok(), "{source}");
        }
    }
    #[test]
    fn permits_square_root_only_on_scalar_f64_without_arguments() {
        for source in [
            "pub fn f(value:f64)->f64 { value.sqrt() }",
            "pub fn f(value:f64)->i64 { let root=value.sqrt(); root.to_bits() as i64 }",
            "pub fn f(value:f64)->f64 { (value * value + 1.0f64).sqrt() }",
        ] {
            assert!(parse(source).is_ok(), "{source}");
        }
        for source in [
            "pub fn f(value:i32)->f64 { value.sqrt() }",
            "pub fn f(value:i64)->f64 { value.sqrt() }",
            "pub fn f(value:&str)->f64 { value.sqrt() }",
            "pub fn f(value:f64)->f64 { value.sqrt(1.0f64) }",
            "pub fn f(value:f64)->f64 { value.sqrt::<f64>() }",
        ] {
            assert!(parse(source).is_err(), "{source}");
        }
    }
    #[test]
    fn rejects_float_expansion_beyond_precision_calculations() {
        for source in [
            "pub fn f() -> f64 { 1.0 }",
            "pub fn f() -> f64 { 1.0f32 }",
            "pub fn f() -> f64 { 1 }",
            "pub fn f() -> f64 { 1e999f64 }",
            "pub fn f() -> f64 { 1_000.0f64 }",
            "pub fn f(x:f64) -> f64 { x + 1 }",
            "pub fn f(x:f64)->bool { x > 1 }",
            "pub fn f(x:f64)->bool { x && x }",
            "pub fn f(x:f64)->f64 { x % 1.0f64 }",
            "pub fn f(x:f64)->f64 { x.exp() }",
            "pub fn f(x:i32)->i32 { x.ln() }",
            "pub fn f(x:i64)->f64 { x as f64 }",
            "pub fn f(x:f64)->i64 { x as i64 }",
            "pub fn f(x:f64)->usize { x as usize }",
            "pub fn f(x:u32)->f64 { x as f64 }",
            "pub fn f()->f64 { let result:f64=1; result }",
            "pub fn f()->f64 { return 1; }",
            "const A:f64=1; pub fn f()->f64 { A }",
            "const A:f64=1.0f64+1.0f64; pub fn f()->f64 {A}",
            "struct Value { number:f64 } pub fn f()->bool {true}",
            "enum Value { Number(f64) } pub fn f()->bool {true}",
            "const TABLE:&[f64]=&[1.0f64]; pub fn f()->bool {true}",
        ] {
            assert!(parse(source).is_err(), "{source}");
        }
    }
}

#[cfg(test)]
mod immutable_record_rebinding_tests {
    use super::parse;
    #[test]
    fn rebinds_an_owned_record_without_mutating_its_fields() {
        let source = "#[derive(Clone)] struct Work { value:String, count:i32 } pub fn f(input:Work)->String { let mut work=input; let old=work.clone(); work=Work {value:old.value.clone(),count:1}; work.value }";
        assert!(parse(source).is_ok());
        for source in [
            "#[derive(Clone)] struct Work { value:String } pub fn f(input:Work)->Work { let mut work=input; work.value=String::new(); work }",
            "#[derive(Clone)] struct Work { value:String } pub fn f(input:Work)->Work { let work=input; work=Work {value:String::new()}; work }",
        ] { assert!(parse(source).is_err(), "{source}"); }
    }
}

#[cfg(test)]
mod float_bits_tests {
    use super::parse;

    #[test]
    fn preserves_signed_ieee_carriers_without_admitting_unsigned_primitives() {
        let source = include_str!("../float_bits_smoke.rs");
        let ast: serde_json::Value = serde_json::from_str(&parse(source).unwrap()).unwrap();
        for (index, operation) in [
            "decode-double",
            "encode-double",
            "decode-single",
            "encode-single",
        ]
        .iter()
        .enumerate()
        {
            let expression = &ast["items"][index]["body"][0]["value"];
            assert_eq!(expression["kind"], "float-bits");
            assert_eq!(expression["operation"], *operation);
            assert_eq!(expression["value"]["kind"], "path");
        }
        for source in [
            "pub fn f(x:i64)->f64 {(f64::from_bits((x as u64)))}",
            "pub fn f(x:i32)->f64 {(f32::from_bits((x as u32))) as f64}",
            "pub fn f(x:f64)->i64 {(x.to_bits()) as i64}",
            "pub fn f(x:f64)->i32 {((x as f32).to_bits()) as i32}",
        ] {
            assert!(parse(source).is_ok(), "{source}");
        }
    }

    #[test]
    fn rejects_other_widths_types_and_conversion_shapes() {
        for source in [
            "pub fn f(x:i32)->f64 {f64::from_bits(x as u64)}",
            "pub fn f(x:i64)->f64 {f32::from_bits(x as u32) as f64}",
            "pub fn f(x:bool)->i64 {x.to_bits() as i64}",
            "pub fn f(x:i32)->i32 {(x as f32).to_bits() as i32}",
            "pub fn f(x:f64)->i32 {x.to_bits() as i32}",
            "pub fn f(x:f64)->i64 {(x as f32).to_bits() as i64}",
            "pub fn f(x:f64)->f64 {x as f32}",
            "pub fn f(x:f32)->f64 {x as f64}",
            "pub fn f(x:i32)->f32 {f32::from_bits(x as u32)}",
            "pub fn f(x:i64)->f64 {f64::from_bits(x)}",
            "pub fn f(x:i64)->f64 {f64::from_bits(x as u32)}",
            "pub fn f(x:i32)->f64 {f32::from_bits(x as u64) as f64}",
            "pub fn f(x:i64)->f64 {f64::from_bits::<u64>(x as u64)}",
            "pub fn f(x:i64)->f64 {f64::from_bits(x as u64, x as u64)}",
            "pub fn f(x:f64)->i64 {x.to_bits(0) as i64}",
            "pub fn f(x:f64)->i64 {x.to_bits::<u64>() as i64}",
            "pub fn f(x:i64)->u64 {x as u64}",
            "pub fn f(x:i32)->u32 {x as u32}",
            "pub fn f(x:f64)->i64 {x as i64}",
            "pub fn f(x:u64)->f64 {f64::from_bits(x)}",
            "struct V {x:f64} pub fn f()->bool {true}",
            "enum V {Value(f64)} pub fn f()->bool {true}",
            "pub fn f(x:i64)->f64 {f64::from_bits((#[allow(unused)] x) as u64)}",
        ] {
            assert!(parse(source).is_err(), "{source}");
        }
    }
}

#[cfg(test)]
mod float_from_text_tests {
    use super::parse;
    #[test]
    fn requires_the_exact_scalar_conversion_shape() {
        assert!(
            parse("pub fn f(value:&str)->f64 {value.parse::<f64>().unwrap_or(0.0f64)}").is_ok()
        );
        for source in [
            "pub fn f(value:&str)->f64 {value.parse::<f64>()}",
            "pub fn f(value:&str)->f64 {value.parse::<f64>().unwrap()}",
            "pub fn f(value:&str)->f64 {value.parse::<f32>().unwrap_or(0.0f64)}",
            "pub fn f(value:&str)->f64 {value.parse::<i32>().unwrap_or(0.0f64)}",
            "pub fn f(value:i32)->f64 {value.parse::<f64>().unwrap_or(0.0f64)}",
            "pub fn f(value:&str)->f64 {value.parse::<f64>().unwrap_or(0)}",
            "pub fn f(value:&str)->f64 {value.parse::<f64>(1).unwrap_or(0.0f64)}",
            "pub fn f(value:&str)->f64 {value.parse::<f64,f64>().unwrap_or(0.0f64)}",
            "pub fn f(value:&str)->f64 {value.parse::<f64>().unwrap_or::<f64>(0.0f64)}",
        ] {
            assert!(parse(source).is_err(), "{source}");
        }
    }
}
#[cfg(test)]
mod index_conversion_tests {
    use super::parse;
    #[test]
    fn accepts_checked_signed_start_and_bounded_match_count() {
        let ast=parse("pub fn f(value:i32,fallback:usize)->i32 { let position:usize=usize::try_from(value).unwrap_or(fallback); position as i32 }").unwrap();
        let ast: serde_json::Value = serde_json::from_str(&ast).unwrap();
        assert_eq!(
            ast["items"][0]["body"][0]["initializer"]["kind"],
            "index-from-signed"
        );
    }
    #[test]
    fn rejects_unchecked_and_general_result_conversions() {
        for source in [
            "pub fn f(value:i32)->usize {value as usize}",
            "pub fn f(value:i32)->usize {usize::try_from(value)}",
            "pub fn f(value:i32)->usize {usize::try_from(value).unwrap()}",
            "pub fn f(value:i64)->usize {usize::try_from(value).unwrap_or(0)}",
            "pub fn f(value:usize)->usize {usize::try_from(value).unwrap_or(0)}",
            "pub fn f(value:i32,fallback:i32)->usize {usize::try_from(value).unwrap_or(fallback)}",
            "pub fn f(value:i32)->usize {usize::try_from(value,0).unwrap_or(0)}",
            "pub fn f(value:i32)->usize {usize::try_from(value).unwrap_or::<usize>(0)}",
            "pub fn f(value:i32)->usize {usize::try_from::<i32>(value).unwrap_or(0)}",
            "pub fn f(value:i32)->i64 {i64::try_from(value).unwrap_or(0i64)}",
            "pub fn f(value:usize)->i64 {value as i64}",
        ] {
            assert!(parse(source).is_err(), "{source}");
        }
    }
}

#[cfg(test)]
mod unit_variant_tests {
    use super::parse;
    const DECLARATIONS: &str = "pub enum Outcome { Count(usize), InvalidPattern, Uncertain }";
    #[test]
    fn tests_units_without_equality_or_payload_binding() {
        let source=format!("{DECLARATIONS} pub fn state(outcome:Outcome)->i32 {{ if let Outcome::InvalidPattern=outcome {{return -1;}} if let Outcome::Count(value)=outcome {{return value as i32;}} 0 }}");
        let ast: serde_json::Value = serde_json::from_str(&parse(&source).unwrap()).unwrap();
        assert_eq!(ast["items"][1]["body"][0]["value"]["kind"], "if-let");
        assert_eq!(
            ast["items"][1]["body"][0]["value"]["payloadBinding"],
            serde_json::Value::Null
        );
    }
    #[test]
    fn rejects_missing_variants_and_incorrect_source_or_pattern_shapes() {
        for body in [
            "pub fn f(outcome:Outcome)->i32 {if let Outcome::Missing=outcome {return 1;} 0}",
            "pub fn f(outcome:Outcome)->i32 {if let Outcome::Count=outcome {return 1;} 0}",
            "pub fn f(outcome:Outcome)->i32 {if let Outcome::InvalidPattern(_)=outcome {return 1;} 0}",
            "pub fn f(outcome:i32)->i32 {if let Outcome::InvalidPattern=outcome {return 1;} 0}",
            "pub fn f(outcome:Outcome)->i32 {if let InvalidPattern=outcome {return 1;} 0}",
            "pub fn f(outcome:Outcome)->i32 {if let Outcome::InvalidPattern=outcome {return 1;} else {return 2;} }",
        ] { assert!(parse(&format!("{DECLARATIONS} {body}")).is_err(),"{body}"); }
    }
}

#[cfg(test)]
mod owned_enum_payload_tests {
    use super::parse;
    #[test]
    fn accepts_owned_capture_batches_with_copy_vector_elements() {
        assert!(parse("#[derive(Clone,Copy)] struct Span {start:usize} struct Batch{groups:Vec<Span>} enum Found{Matches(Batch),Invalid} pub fn f(outcome:Found)->usize{if let Found::Matches(batch)=outcome{return batch.groups.len();} 0}").is_ok());
        assert!(parse("enum Found{Matches(Vec<usize>),Invalid} pub fn f(outcome:Found)->usize{if let Found::Matches(groups)=outcome{return groups.len();} 0}").is_ok());
    }
    #[test]
    fn rejects_unlowered_or_borrowed_mutable_payloads() {
        for source in [
            "struct Batch{groups:Vec<String>} enum Found{Matches(Batch)} pub fn f(outcome:Found)->usize{if let Found::Matches(batch)=outcome{return 1;} 0}",
            "struct Item{text:String} struct Batch{groups:Vec<Item>} enum Found{Matches(Batch)} pub fn f(outcome:Found)->usize{if let Found::Matches(batch)=outcome{return 1;} 0}",
            "struct Batch{groups:&[usize]} enum Found{Matches(Batch)} pub fn f(outcome:Found)->usize{if let Found::Matches(batch)=outcome{return 1;} 0}",
        ] { assert!(parse(source).is_err(),"{source}"); }
    }
}

#[cfg(test)]
mod private_owned_state_tests {
    use super::parse;

    #[test]
    fn accepts_private_entity_arena_snapshots_and_whole_record_replacement() {
        assert!(parse("#[derive(Clone,Copy)] struct Span{start:usize} #[derive(Clone)] struct Arena{characters:Vec<char>,entries:Vec<Span>} pub fn f(input:Arena)->usize{let saved=input.clone();let mut current=input;current=saved.clone();current.characters.len()}").is_ok());
    }

    #[test]
    fn rejects_public_vectors_unsupported_elements_and_field_builders() {
        for source in [
            "#[derive(Clone)] pub struct Arena{characters:Vec<char>}",
            "#[derive(Clone)] struct Arena{characters:Vec<String>}",
            "#[derive(Clone)] struct Arena{characters:Vec<char>} pub fn f(mut input:Arena)->Arena{input.characters.push('a');input}",
        ] {
            assert!(parse(source).is_err(), "{source}");
        }
    }
    #[test]
    fn accepts_exported_owned_value_payloads_with_copy_records() {
        let source = "#[derive(Clone,Copy)] pub struct Vertex { pub x:i64, pub y:i64 } #[derive(Clone)] pub struct Payload { pub closed:bool, pub points:Vec<Vertex> } #[derive(Clone)] pub enum Value { Unknown, Item(Payload) } pub fn open(input:Value)->Value { if let Value::Item(value)=input { return Value::Item(Payload{closed:false,points:value.points}); } input }";
        assert!(parse(source).is_ok());
        for rejected in [
            "#[derive(Clone)] pub struct Payload { pub points:Vec<char> }",
            "#[derive(Clone)] pub struct Payload { points:Vec<char> } #[derive(Clone)] pub enum Value { Item(Payload) }",
            "#[derive(Clone)] pub struct Payload { pub closed:bool, points:Vec<char> } #[derive(Clone)] pub enum Value { Item(Payload) }",
            "#[derive(Clone)] pub enum Value { Item(Vec<char>) }",
        ] { assert!(parse(rejected).is_err(), "{rejected}"); }
    }

    #[test]
    fn accepts_clone_value_enum_vectors_and_indexed_clones() {
        let source = "#[derive(Clone)] pub enum Argument { Unknown, Null, Text(String) } #[derive(Clone)] pub struct Arguments { pub items:Vec<Argument> } #[derive(Clone)] pub enum Batch { Value(Arguments) } pub fn append(input:Batch,value:Argument)->Batch { if let Batch::Value(batch)=input { let mut items=batch.items; let first=items[0].clone(); items[0]=value; items.push(first); return Batch::Value(Arguments{items:items}); } input }";
        let parsed: serde_json::Value = serde_json::from_str(&parse(source).unwrap()).unwrap();
        assert_eq!(
            parsed["items"][1]["fields"][0]["type"]["segments"][0],
            "Vec"
        );
        assert_eq!(
            parsed["items"][1]["fields"][0]["type"]["typeArguments"][0]["segments"][0],
            "Argument"
        );
        assert!(parse("#[derive(Clone)] enum Flag { Null, Value(bool) } pub fn f(input:Flag)->Flag { let mut items:Vec<Flag>=Vec::new(); items.push(input); items[0].clone() }").is_ok());
        for rejected in [
            "enum Item { Text(String) } struct Batch { items:Vec<Item> }",
            "#[derive(Clone)] enum Item { Text(String) } fn f(items:Vec<Item>)->Vec<Item> { items.clone() }",
            "#[derive(Clone)] enum Item { Text(String) } fn f(items:&Vec<Item>)->usize { items.len() }",
            "#[derive(Clone)] enum Item { Text(String) } struct Batch { items:Vec<Item> } fn f(mut input:Batch)->Batch { input.items.push(Item::Text(\"x\".to_owned())); input }",
            "#[derive(Clone)] enum Item { Text(String) } fn f()->usize { let mut items:Vec<Item>=Vec::new(); items.push(1); items.len() }",
        ] {
            assert!(parse(rejected).is_err(), "{rejected}");
        }
    }

    #[test]
    fn accepts_owned_record_vectors_and_nested_contexts() {
        for accepted in [
            "#[derive(Clone)] struct Entry { value:String } #[derive(Clone)] struct Arena { entries:Vec<Entry> } pub fn copy(input:Arena)->Arena { let mut entries=input.entries; let saved=entries[0].clone(); entries[0]=saved.clone(); entries.push(saved); Arena{entries} }",
            "#[derive(Clone)] pub struct Entry {pub label:String,pub points:Vec<char>} #[derive(Clone)] pub struct Context {pub entries:Vec<Entry>} #[derive(Clone)] pub struct Payload {pub context:Context} #[derive(Clone)] pub enum Value {Item(Payload)} pub fn copy(input:Value)->Value {input.clone()}",
            "#[derive(Clone)] struct Node { children:Vec<Node>, label:String } pub fn copy(input:Node)->Node {input.clone()}",
        ] { parse(accepted).unwrap_or_else(|error| panic!("{error}: {accepted}")); }
        for rejected in [
            "#[derive(Clone)] pub struct Context {pub labels:Vec<char>} #[derive(Clone)] pub struct Payload {context:Context} #[derive(Clone)] pub enum Value {Item(Payload)}",
            "struct Inner {label:String} #[derive(Clone)] struct Outer {inner:Inner}",
            "#[derive(Clone)] struct Node {child:Node}",
            "#[derive(Clone)] struct Node {children:Vec<Node>,child:Node}",
            "#[derive(Clone)] struct Node {children:Vec<Node>,invalid:Vec<String>}",
            "#[derive(Clone)] struct Entry {value:String} fn f(input:Vec<Entry>)->Vec<Entry> {input.clone()}",
        ] { assert!(parse(rejected).is_err(),"{rejected}"); }
    }

    #[test]
    fn accepts_recursive_owned_values_only_through_vectors() {
        for accepted in [
            "#[derive(Clone)] pub enum Cell { Null, Number(i64), Array(Payload) } #[derive(Clone)] pub struct Payload { pub items:Vec<Cell> } pub fn copy_cell(input:Cell)->Cell { input.clone() }",
            "#[derive(Clone)] pub enum Outer { Null, Item(OuterPayload) } #[derive(Clone)] pub struct OuterPayload { pub items:Vec<Inner> } #[derive(Clone)] pub enum Inner { Number(i32), Item(InnerPayload) } #[derive(Clone)] pub struct InnerPayload { pub items:Vec<Outer> }",
        ] {
            assert!(parse(accepted).is_ok(), "{accepted}");
        }
        for rejected in [
            "#[derive(Clone)] enum Cell { Array(Payload) } #[derive(Clone)] struct Payload { value:Cell }",
            "#[derive(Clone)] enum Cell { Array(Payload) } #[derive(Clone)] struct Payload { items:Vec<Cell>, direct:Cell }",
            "#[derive(Clone)] enum Cell { Array(Payload) } #[derive(Clone)] struct Payload { items:Vec<Cell>, invalid:Vec<String> }",
            "#[derive(Clone)] pub enum Cell { Array(Payload) } #[derive(Clone)] pub struct Payload { items:Vec<Cell> }",
            "enum Cell { Array(Payload) } #[derive(Clone)] struct Payload { items:Vec<Cell> }",
        ] {
            assert!(parse(rejected).is_err(), "{rejected}");
        }
    }
}
