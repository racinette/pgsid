use syn::{BinOp, Expr, Fields, FnArg, Item, Pat, ReturnType, Stmt, Type};

type Result = std::result::Result<(), String>;

fn no_attrs(attrs: &[syn::Attribute]) -> Result {
    if attrs.is_empty() {
        Ok(())
    } else {
        Err("attributes are outside the syntax subset".into())
    }
}

fn path(path: &syn::Path, max_segments: usize) -> Result {
    if path.leading_colon.is_some()
        || path.segments.is_empty()
        || path.segments.len() > max_segments
        || path
            .segments
            .iter()
            .any(|segment| !matches!(segment.arguments, syn::PathArguments::None))
    {
        return Err("path is outside the syntax subset".into());
    }
    Ok(())
}

fn unparenthesized(mut value: &Expr) -> Option<&Expr> {
    loop {
        match value {
            Expr::Paren(node) if node.attrs.is_empty() => value = &node.expr,
            Expr::Group(node) if node.attrs.is_empty() => value = &node.expr,
            Expr::Paren(_) | Expr::Group(_) => return None,
            _ => return Some(value),
        }
    }
}

fn cast_value<'a>(value: &'a Expr, target: &str) -> Option<&'a Expr> {
    let Expr::Cast(cast) = unparenthesized(value)? else {
        return None;
    };
    if !cast.attrs.is_empty()
        || !matches!(&*cast.ty, Type::Path(name) if name.qself.is_none() && name.path.is_ident(target))
    {
        return None;
    }
    Some(&cast.expr)
}

fn bits_constructor<'a>(value: &'a Expr, owner: &str, word: &str) -> Option<&'a Expr> {
    let Expr::Call(call) = unparenthesized(value)? else {
        return None;
    };
    let Expr::Path(callee) = &*call.func else {
        return None;
    };
    if !call.attrs.is_empty()
        || call.args.len() != 1
        || !callee.attrs.is_empty()
        || callee.qself.is_some()
        || path(&callee.path, 2).is_err()
        || callee.path.segments.len() != 2
        || callee.path.segments[0].ident != owner
        || callee.path.segments[1].ident != "from_bits"
    {
        return None;
    }
    cast_value(&call.args[0], word)
}

pub(crate) fn float_bits(
    value: &Expr,
) -> Option<(&Expr, &'static str, &'static str, &'static str)> {
    if let Some(bits) = bits_constructor(value, "f64", "u64") {
        return Some((bits, "decode-double", "i64", "f64"));
    }
    if let Some(inner) = cast_value(value, "f64") {
        if let Some(bits) = bits_constructor(inner, "f32", "u32") {
            return Some((bits, "decode-single", "i32", "f64"));
        }
    }
    for (target, operation, result) in [
        ("i64", "encode-double", "i64"),
        ("i32", "encode-single", "i32"),
    ] {
        let Some(inner) = cast_value(value, target) else {
            continue;
        };
        let Expr::MethodCall(call) = unparenthesized(inner)? else {
            continue;
        };
        if !call.attrs.is_empty()
            || call.method != "to_bits"
            || call.turbofish.is_some()
            || !call.args.is_empty()
        {
            continue;
        }
        if target == "i64" {
            return Some((&call.receiver, operation, "f64", result));
        }
        if let Some(input) = cast_value(&call.receiver, "f32") {
            return Some((input, operation, "f64", result));
        }
    }
    None
}

pub(crate) fn character_from_codepoint(call: &syn::ExprMethodCall) -> Option<(&Expr, &Expr)> {
    if !call.attrs.is_empty()
        || call.turbofish.is_some()
        || call.method != "unwrap_or"
        || call.args.len() != 1
    {
        return None;
    }
    let Expr::Call(constructor) = &*call.receiver else {
        return None;
    };
    let Expr::Path(callee) = &*constructor.func else {
        return None;
    };
    if !constructor.attrs.is_empty()
        || constructor.args.len() != 1
        || !callee.attrs.is_empty()
        || callee.qself.is_some()
        || path(&callee.path, 2).is_err()
        || callee.path.segments.len() != 2
        || callee.path.segments[0].ident != "char"
        || callee.path.segments[1].ident != "from_u32"
    {
        return None;
    }
    let Expr::Cast(cast) = &constructor.args[0] else {
        return None;
    };
    let Type::Path(target) = &*cast.ty else {
        return None;
    };
    if !cast.attrs.is_empty() || target.qself.is_some() || !target.path.is_ident("u32") {
        return None;
    }
    Some((&cast.expr, &call.args[0]))
}

pub(crate) fn index_from_signed(call: &syn::ExprMethodCall) -> Option<(&Expr, &Expr)> {
    if !call.attrs.is_empty()
        || call.turbofish.is_some()
        || call.method != "unwrap_or"
        || call.args.len() != 1
    {
        return None;
    }
    let Expr::Call(constructor) = &*call.receiver else {
        return None;
    };
    let Expr::Path(callee) = &*constructor.func else {
        return None;
    };
    if !constructor.attrs.is_empty()
        || constructor.args.len() != 1
        || !callee.attrs.is_empty()
        || callee.qself.is_some()
        || path(&callee.path, 2).is_err()
        || callee.path.segments.len() != 2
        || callee.path.segments[0].ident != "usize"
        || callee.path.segments[1].ident != "try_from"
    {
        return None;
    }
    Some((&constructor.args[0], &call.args[0]))
}

pub(crate) fn float_from_text(call: &syn::ExprMethodCall) -> Option<(&Expr, &Expr)> {
    if !call.attrs.is_empty()
        || call.turbofish.is_some()
        || call.method != "unwrap_or"
        || call.args.len() != 1
    {
        return None;
    }
    let Expr::MethodCall(parser) = &*call.receiver else {
        return None;
    };
    let Some(arguments) = &parser.turbofish else {
        return None;
    };
    if !parser.attrs.is_empty()
        || parser.method != "parse"
        || !parser.args.is_empty()
        || arguments.args.len() != 1
    {
        return None;
    }
    if !matches!(&arguments.args[0], syn::GenericArgument::Type(Type::Path(name)) if name.qself.is_none() && name.path.is_ident("f64"))
    {
        return None;
    }
    Some((&parser.receiver, &call.args[0]))
}

fn ty(ty: &Type) -> Result {
    match ty {
        Type::Reference(reference)
            if reference.mutability.is_none()
                && reference.lifetime.is_none()
                && matches!(&*reference.elem, Type::Slice(slice) if matches!(&*slice.elem, Type::Path(element) if element.path.is_ident("u8"))) =>
        {
            Ok(())
        }
        Type::Reference(reference) if reference.mutability.is_none() => self::ty(&reference.elem),
        Type::Path(name) if name.qself.is_none() && name.path.segments.len() == 1 => {
            let segment = &name.path.segments[0];
            if segment.ident == "Vec" {
                let syn::PathArguments::AngleBracketed(arguments) = &segment.arguments else {
                    return Err("Vec needs one type argument".into());
                };
                if arguments.args.len() != 1 {
                    return Err("Vec needs one type argument".into());
                }
                let syn::GenericArgument::Type(inner) = &arguments.args[0] else {
                    return Err("Vec needs one type argument".into());
                };
                self::ty(inner)
            } else if let syn::PathArguments::AngleBracketed(arguments) = &segment.arguments {
                if arguments.args.len() != 1
                    || !matches!(&arguments.args[0], syn::GenericArgument::Lifetime(_))
                {
                    return Err("type accepts only one lifetime argument".into());
                }
                Ok(())
            } else {
                path(&name.path, 1)
            }
        }
        _ => Err("type is outside the syntax subset".into()),
    }
}

fn static_slice_element(value: &Type) -> std::result::Result<&Type, String> {
    let Type::Reference(reference) = value else {
        return Err("static table must borrow a slice".into());
    };
    if reference.mutability.is_some() || reference.lifetime.is_some() {
        return Err("static table must use an immutable slice reference".into());
    }
    let Type::Slice(slice) = &*reference.elem else {
        return Err("static table must borrow a slice".into());
    };
    let element = &*slice.elem;
    let valid = matches!(element, Type::Path(path) if path.path.is_ident("usize") || path.path.is_ident("u16") || path.path.is_ident("i32") || path.path.is_ident("i64"))
        || matches!(element, Type::Reference(reference) if reference.mutability.is_none() && reference.lifetime.is_none() && matches!(&*reference.elem, Type::Path(path) if path.path.is_ident("str")));
    if !valid {
        return Err("static table elements must be usize, u16, i32, i64, or &str".into());
    }
    Ok(element)
}

fn static_table(node: &syn::ItemConst) -> Result {
    if !matches!(node.vis, syn::Visibility::Inherited) {
        return Err("static tables must remain private".into());
    }
    static_slice_element(&node.ty)?;
    let Expr::Reference(reference) = &*node.expr else {
        return Err("static table requires a borrowed array literal".into());
    };
    if reference.mutability.is_some() || !reference.attrs.is_empty() {
        return Err("static table borrow must be immutable".into());
    }
    let Expr::Array(array) = &*reference.expr else {
        return Err("static table requires an array literal".into());
    };
    no_attrs(&array.attrs)?;
    for value in &array.elems {
        let literal = matches!(value, Expr::Lit(_))
            || matches!(value, Expr::Unary(unary) if matches!(&*unary.expr, Expr::Lit(syn::ExprLit { lit: syn::Lit::Int(_), .. })));
        if !literal {
            return Err("static table elements must be literals".into());
        }
        expr(value)?;
    }
    Ok(())
}

fn pat(pat: &Pat) -> Result {
    match pat {
        Pat::Ident(ident)
            if ident.attrs.is_empty() && ident.by_ref.is_none() && ident.subpat.is_none() =>
        {
            Ok(())
        }
        Pat::Type(typed) if typed.attrs.is_empty() => {
            self::pat(&typed.pat)?;
            ty(&typed.ty)
        }
        _ => Err("pattern is outside the syntax subset".into()),
    }
}

fn expr(expr: &Expr) -> Result {
    if let Some((value, _, _, _)) = float_bits(expr) {
        return self::expr(value);
    }
    match expr {
        Expr::Path(node) if node.attrs.is_empty() && node.qself.is_none() => path(&node.path, 2),
        Expr::Lit(node)
            if node.attrs.is_empty()
                && matches!(
                    node.lit,
                    syn::Lit::Int(_)
                        | syn::Lit::Float(_)
                        | syn::Lit::Char(_)
                        | syn::Lit::Str(_)
                        | syn::Lit::Bool(_)
                ) =>
        {
            Ok(())
        }
        Expr::Paren(node) if node.attrs.is_empty() => self::expr(&node.expr),
        Expr::Group(node) if node.attrs.is_empty() => self::expr(&node.expr),
        Expr::Unary(node) if node.attrs.is_empty() && matches!(node.op, syn::UnOp::Neg(_)) => {
            self::expr(&node.expr)
        }
        Expr::Reference(node)
            if node.attrs.is_empty()
                && node.mutability.is_none()
                && matches!(&*node.expr, Expr::Path(path) if path.path.segments.len() == 1) =>
        {
            self::expr(&node.expr)
        }
        Expr::Cast(node) if node.attrs.is_empty() => {
            if !matches!(&*node.ty, Type::Path(target) if target.path.is_ident("f64") || target.path.is_ident("u32") || target.path.is_ident("usize") || target.path.is_ident("i64") || target.path.is_ident("i32") || target.path.is_ident("u8"))
            {
                return Err("cast target is outside the syntax subset".into());
            }
            self::expr(&node.expr)
        }
        Expr::Binary(node) if node.attrs.is_empty() => {
            if !matches!(
                node.op,
                BinOp::Add(_)
                    | BinOp::Sub(_)
                    | BinOp::Mul(_)
                    | BinOp::Div(_)
                    | BinOp::Rem(_)
                    | BinOp::Lt(_)
                    | BinOp::Le(_)
                    | BinOp::Gt(_)
                    | BinOp::Ge(_)
                    | BinOp::Eq(_)
                    | BinOp::Ne(_)
                    | BinOp::And(_)
                    | BinOp::Or(_)
            ) {
                return Err("binary operator is outside the syntax subset".into());
            }
            self::expr(&node.left)?;
            self::expr(&node.right)
        }
        Expr::Field(node)
            if node.attrs.is_empty() && matches!(node.member, syn::Member::Named(_)) =>
        {
            self::expr(&node.base)
        }
        Expr::Index(node) if node.attrs.is_empty() => {
            self::expr(&node.expr)?;
            self::expr(&node.index)
        }
        Expr::MethodCall(node) if node.attrs.is_empty() && node.turbofish.is_none() => {
            if let Some((value, fallback)) = index_from_signed(node) {
                self::expr(value)?;
                return self::expr(fallback);
            }
            if let Some((value, fallback)) = float_from_text(node) {
                self::expr(value)?;
                return self::expr(fallback);
            }
            if let Some((value, fallback)) = character_from_codepoint(node) {
                self::expr(value)?;
                return self::expr(fallback);
            }
            let method = node.method.to_string();
            if method == "len" && node.args.is_empty() {
                return self::expr(&node.receiver);
            }
            if matches!(
                method.as_str(),
                "to_ascii_lowercase" | "to_owned" | "as_str" | "clone" | "abs" | "sqrt"
            ) && node.args.is_empty()
            {
                return self::expr(&node.receiver);
            }
            if method == "collect" && node.args.is_empty() {
                let Expr::MethodCall(chars) = &*node.receiver else {
                    return Err("only chars().collect() is in the syntax subset".into());
                };
                if !chars.attrs.is_empty()
                    || chars.turbofish.is_some()
                    || chars.method != "chars"
                    || !chars.args.is_empty()
                {
                    return Err("only chars().collect() is in the syntax subset".into());
                }
                return self::expr(&chars.receiver);
            }
            Err("method call is outside the syntax subset".into())
        }
        Expr::Struct(node) if node.attrs.is_empty() && node.rest.is_none() => {
            path(&node.path, 1)?;
            for field in &node.fields {
                no_attrs(&field.attrs)?;
                if !matches!(field.member, syn::Member::Named(_)) {
                    return Err("tuple fields are outside the syntax subset".into());
                }
                self::expr(&field.expr)?;
            }
            Ok(())
        }
        Expr::Call(node) if node.attrs.is_empty() => {
            let Expr::Path(callee) = &*node.func else {
                return Err("only named calls are in the syntax subset".into());
            };
            no_attrs(&callee.attrs)?;
            if callee.qself.is_some() {
                return Err("qualified calls are outside the syntax subset".into());
            }
            path(&callee.path, 2)?;
            if callee.path.segments.len() == 2
                && (callee.path.segments[0].ident == "Vec"
                    || callee.path.segments[0].ident == "String")
                && callee.path.segments[1].ident == "new"
                && node.args.is_empty()
            {
                return Ok(());
            }
            if callee.path.segments.len() == 1 {
                for arg in &node.args {
                    self::expr(arg)?;
                }
                return Ok(());
            }
            if callee.path.segments.len() != 2 || node.args.len() != 1 {
                return Err("call is outside the syntax subset".into());
            }
            for arg in &node.args {
                self::expr(arg)?;
            }
            Ok(())
        }
        _ => Err("expression is outside the syntax subset".into()),
    }
}

fn returns_from_both_branches(branch: &syn::ExprIf) -> bool {
    let Some((_, alternate)) = &branch.else_branch else {
        return false;
    };
    let alternate_returns = match &**alternate {
        Expr::Block(alternate) => returns_from_block(&alternate.block),
        Expr::If(alternate) => returns_from_both_branches(alternate),
        _ => false,
    };
    returns_from_block(&branch.then_branch) && alternate_returns
}

fn returns_from_block(block: &syn::Block) -> bool {
    match block.stmts.last() {
        Some(Stmt::Expr(Expr::Return(_), _)) => true,
        Some(Stmt::Expr(Expr::If(branch), _)) => returns_from_both_branches(branch),
        _ => false,
    }
}

fn if_statement(branch: &syn::ExprIf) -> Result {
    no_attrs(&branch.attrs)?;
    if let Expr::Let(binding) = &*branch.cond {
        if !binding.attrs.is_empty() || branch.else_branch.is_some() {
            return Err("if-let attributes and else branches are outside the subset".into());
        }
        let name = if let Pat::TupleStruct(pattern) = &*binding.pat {
            no_attrs(&pattern.attrs)?;
            path(&pattern.path, 2)?;
            if pattern.path.segments.len() != 2 || pattern.elems.len() != 1 {
                return Err("if-let needs one payload binding".into());
            }
            match &pattern.elems[0] {
                Pat::Ident(name) => {
                    if !name.attrs.is_empty()
                        || name.by_ref.is_some()
                        || name.mutability.is_some()
                        || name.subpat.is_some()
                    {
                        return Err("if-let payload binding must be immutable".into());
                    }
                    Some(name)
                }
                Pat::Wild(wildcard) => {
                    no_attrs(&wildcard.attrs)?;
                    None
                }
                _ => return Err("if-let payload must be an identifier or wildcard".into()),
            }
        } else if let Pat::Path(pattern) = &*binding.pat {
            no_attrs(&pattern.attrs)?;
            if pattern.qself.is_some() {
                return Err("if-let unit pattern must name an enum variant".into());
            }
            path(&pattern.path, 2)?;
            if pattern.path.segments.len() != 2 {
                return Err("if-let unit pattern must name an enum variant".into());
            }
            None
        } else {
            return Err("if-let needs an enum variant".into());
        };
        let Expr::Path(source) = &*binding.expr else {
            return Err("if-let source must be an identifier".into());
        };
        no_attrs(&source.attrs)?;
        if source.qself.is_some() {
            return Err("if-let source must be an identifier".into());
        }
        path(&source.path, 1)?;
        if name.is_some_and(|name| name.ident == source.path.segments[0].ident) {
            return Err("if-let payload binding must differ from its source".into());
        }
        self::expr(&binding.expr)?;
    } else {
        expr(&branch.cond)?;
    }
    block(&branch.then_branch, false)?;
    if let Some((_, alternate)) = &branch.else_branch {
        match &**alternate {
            Expr::Block(alternate) => {
                no_attrs(&alternate.attrs)?;
                block(&alternate.block, false)?;
            }
            Expr::If(alternate) => if_statement(alternate)?,
            _ => return Err("else branch must be a block or if".into()),
        }
    }
    Ok(())
}

fn block(block: &syn::Block, function_body: bool) -> Result {
    for (index, statement) in block.stmts.iter().enumerate() {
        if index + 1 == block.stmts.len() {
            if let Stmt::Expr(value, None) = statement {
                if matches!(value, Expr::If(branch) if branch.else_branch.is_some() && !returns_from_both_branches(branch))
                {
                    return Err("expression-valued if is outside the syntax subset".into());
                }
                if !function_body
                    && !matches!(
                        value,
                        Expr::Return(_) | Expr::Break(_) | Expr::If(_) | Expr::While(_)
                    )
                {
                    return Err("branch tail value is outside the syntax subset".into());
                }
            }
        }
        match statement {
            Stmt::Local(local) => {
                no_attrs(&local.attrs)?;
                pat(&local.pat)?;
                let Some(init) = &local.init else {
                    return Err("uninitialized local is outside the syntax subset".into());
                };
                if init.diverge.is_some() {
                    return Err("let-else is outside the syntax subset".into());
                }
                expr(&init.expr)?;
            }
            Stmt::Expr(Expr::Return(node), _) if node.attrs.is_empty() => {
                let Some(value) = &node.expr else {
                    return Err("bare return is outside the syntax subset".into());
                };
                expr(value)?;
            }
            Stmt::Expr(Expr::Break(node), _)
                if node.attrs.is_empty() && node.label.is_none() && node.expr.is_none() => {}
            Stmt::Expr(Expr::If(node), _) => if_statement(node)?,
            Stmt::Expr(Expr::While(node), _) if node.attrs.is_empty() && node.label.is_none() => {
                expr(&node.cond)?;
                self::block(&node.body, false)?;
            }
            Stmt::Expr(Expr::Binary(node), _)
                if node.attrs.is_empty() && matches!(node.op, BinOp::AddAssign(_)) =>
            {
                expr(&node.left)?;
                expr(&node.right)?;
            }
            Stmt::Expr(Expr::Assign(node), _) if node.attrs.is_empty() => {
                expr(&node.left)?;
                expr(&node.right)?;
            }
            Stmt::Expr(Expr::MethodCall(node), _)
                if node.attrs.is_empty()
                    && node.turbofish.is_none()
                    && (node.method == "push" || node.method == "push_str")
                    && node.args.len() == 1 =>
            {
                expr(&node.receiver)?;
                expr(&node.args[0])?;
            }
            Stmt::Expr(value, _) => expr(value)?,
            _ => return Err("statement is outside the syntax subset".into()),
        }
    }
    Ok(())
}

pub fn check(file: &syn::File) -> Result {
    no_attrs(&file.attrs)?;
    for item in &file.items {
        crate::checked_item::enter(item);
        match item {
            Item::Const(node) => {
                no_attrs(&node.attrs)?;
                if matches!(&*node.ty, Type::Reference(reference) if matches!(&*reference.elem, Type::Slice(_)))
                {
                    static_table(node)?;
                } else {
                    ty(&node.ty)?;
                    expr(&node.expr)?;
                }
            }
            Item::Struct(node) => {
                if node.generics.where_clause.is_some()
                    || node.generics.params.len() > 1
                    || node
                        .generics
                        .params
                        .iter()
                        .any(|param| !matches!(param, syn::GenericParam::Lifetime(_)))
                {
                    return Err("struct generics are outside the syntax subset".into());
                }
                let Fields::Named(fields) = &node.fields else {
                    return Err("only named structs are in the syntax subset".into());
                };
                for field in &fields.named {
                    no_attrs(&field.attrs)?;
                    ty(&field.ty)?;
                }
            }
            Item::Enum(node) => {
                if node.variants.is_empty() {
                    return Err("empty enums are outside the syntax subset".into());
                }
                if node.generics.where_clause.is_some()
                    || node.generics.params.len() > 1
                    || node
                        .generics
                        .params
                        .iter()
                        .any(|param| !matches!(param, syn::GenericParam::Lifetime(_)))
                {
                    return Err("enum generics are outside the syntax subset".into());
                }
                for variant in &node.variants {
                    no_attrs(&variant.attrs)?;
                    if variant.discriminant.is_some() {
                        return Err("enum discriminants are outside the syntax subset".into());
                    }
                    match &variant.fields {
                        Fields::Unit => {}
                        Fields::Unnamed(fields) if fields.unnamed.len() == 1 => {
                            let field = &fields.unnamed[0];
                            no_attrs(&field.attrs)?;
                            ty(&field.ty)?;
                        }
                        _ => return Err("enum fields are outside the syntax subset".into()),
                    }
                }
            }
            Item::Fn(node) => {
                if node
                    .attrs
                    .iter()
                    .any(|attribute| !crate::validate::doc_hidden(attribute))
                {
                    return Err("attributes are outside the syntax subset".into());
                }
                let sig = &node.sig;
                if sig.asyncness.is_some()
                    || sig.constness.is_some()
                    || sig.unsafety.is_some()
                    || sig.abi.is_some()
                    || sig.variadic.is_some()
                    || !sig.generics.params.is_empty()
                    || sig.generics.where_clause.is_some()
                {
                    return Err("function modifiers are outside the syntax subset".into());
                }
                for arg in &sig.inputs {
                    let FnArg::Typed(arg) = arg else {
                        return Err("receiver is outside the syntax subset".into());
                    };
                    no_attrs(&arg.attrs)?;
                    pat(&arg.pat)?;
                    ty(&arg.ty)?;
                }
                let ReturnType::Type(_, output) = &sig.output else {
                    return Err("explicit return type is required".into());
                };
                ty(output)?;
                block(&node.block, true)?;
            }
            _ => return Err("top-level item is outside the syntax subset".into()),
        }
    }
    crate::checked_item::leave();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::check;

    #[test]
    fn accepts_current_slice() {
        let file = syn::parse_file(include_str!("../transpiler_smoke.rs")).unwrap();
        assert!(check(&file).is_ok());
    }

    #[test]
    fn rejects_unlowered_constructs() {
        for source in [
            "pub fn f() -> usize { loop {} }",
            "pub fn f() -> usize { let x = 1 << 2; x }",
            "pub fn f() -> usize { let mut x = 1; let y = x += 1; y }",
            "pub fn f() -> usize { std::mem::size_of::<usize>() }",
            "pub fn f() -> usize { let x = vec![1]; x.len() }",
            "pub fn f() -> usize { Outcome::Found(1, 2) }",
            "enum Empty {}",
            "#[allow(dead_code)] const X: usize = 1;",
            "pub fn f() -> usize { let x = 1; unsafe { x } }",
            "pub fn f(value: char) -> i32 { value as i16 }",
            "pub fn f(value: bool) -> usize { if value { 1 } else { 2 } }",
            "pub fn f(value: bool) -> usize { let result = if value { 1 } else { 2 }; result }",
            "pub struct Generic<T> { pub value: T }",
            "pub struct TwoLifetimes<'a, 'b> { pub left: &'a str, pub right: &'b str }",
            "pub enum GenericEnum<T> { Value(T) }",
            "pub fn f(value: bool) -> bool { if let Some(x) = value { return x; } false }",
        ] {
            let file = syn::parse_file(source).unwrap();
            assert!(check(&file).is_err(), "accepted: {source}");
        }
    }
}
