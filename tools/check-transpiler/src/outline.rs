use serde_json::{json, Value};
use std::collections::BTreeSet;
use syn::parse::ParseStream;
use syn::punctuated::Punctuated;
use syn::spanned::Spanned;
use syn::visit::{self, Visit};
use syn::Token;

use crate::validate::Result;

// The top-level items of each Rust file: where each ends in its file, the name it declares, and
// the paths and macro tokens it names, each path also as its segments alone. A name a local binding
// shadows names nothing outside the item. A bare identifier pattern names a constant where one is
// in scope and binds otherwise, which only the declarations around the item decide, so those names
// are given apart. Any Rust file is read, not only the evaluator dialect.
pub fn outline(sources: &Value) -> Result<String> {
    let sources = sources
        .as_array()
        .ok_or("an outline request lists file sources")?;
    let files = sources
        .iter()
        .map(|source| {
            let text = source.as_str().ok_or("a file source is text")?;
            let file = syn::parse_file(text).map_err(|error| error.to_string())?;
            Ok(Value::Array(file.items.iter().map(item).collect()))
        })
        .collect::<Result<Vec<_>>>()?;
    serde_json::to_string(&json!({ "files": files })).map_err(|error| error.to_string())
}

fn item(declaration: &syn::Item) -> Value {
    let (kind, name) = match declaration {
        syn::Item::Fn(node) => ("fn", Some(&node.sig.ident)),
        syn::Item::Struct(node) => ("struct", Some(&node.ident)),
        syn::Item::Enum(node) => ("enum", Some(&node.ident)),
        syn::Item::Const(node) => ("const", Some(&node.ident)),
        syn::Item::Static(node) => ("static", Some(&node.ident)),
        syn::Item::Type(node) => ("type", Some(&node.ident)),
        syn::Item::Trait(node) => ("trait", Some(&node.ident)),
        syn::Item::Union(node) => ("union", Some(&node.ident)),
        syn::Item::Mod(node) => ("mod", Some(&node.ident)),
        syn::Item::Use(_) => ("use", None),
        syn::Item::Impl(_) => ("impl", None),
        _ => ("other", None),
    };
    let mut names = Names::default();
    names.visit_item(declaration);
    json!({
        "kind": kind,
        "name": name.map(|name| name.to_string()),
        "end": declaration.span().byte_range().end,
        "references": names.references,
        "paths": names.paths,
        "patterns": names.patterns,
    })
}

// `matches!(value, pattern if guard)`.
fn matches_body(input: ParseStream) -> syn::Result<(syn::Expr, syn::Pat, Option<syn::Expr>)> {
    let value = input.parse()?;
    input.parse::<Token![,]>()?;
    let pattern = syn::Pat::parse_multi_with_leading_vert(input)?;
    let guard = if input.parse::<Option<Token![if]>>()?.is_some() {
        Some(input.parse()?)
    } else {
        None
    };
    input.parse::<Option<Token![,]>>()?;
    Ok((value, pattern, guard))
}

#[derive(Default)]
struct Names {
    scopes: Vec<BTreeSet<String>>,
    references: BTreeSet<String>,
    paths: BTreeSet<Vec<String>>,
    patterns: BTreeSet<String>,
    // Set while a pattern is visited: its bare identifiers bind.
    binding: bool,
}

impl Names {
    fn bound(&self, name: &str) -> bool {
        self.scopes.iter().any(|scope| scope.contains(name))
    }

    fn scoped(&mut self, f: impl FnOnce(&mut Self)) {
        self.scopes.push(BTreeSet::new());
        f(self);
        self.scopes.pop();
    }

    fn bind(&mut self, pattern: &syn::Pat) {
        let binding = std::mem::replace(&mut self.binding, true);
        self.visit_pat(pattern);
        self.binding = binding;
    }

    fn tokens(&mut self, tokens: &proc_macro2::TokenStream) {
        for token in tokens.clone() {
            match token {
                proc_macro2::TokenTree::Ident(ident) => {
                    self.references.insert(ident.to_string());
                }
                proc_macro2::TokenTree::Group(group) => self.tokens(&group.stream()),
                _ => {}
            }
        }
    }

    fn function(&mut self, signature: &syn::Signature, block: Option<&syn::Block>) {
        self.scoped(|names| {
            for input in &signature.inputs {
                if let syn::FnArg::Typed(argument) = input {
                    names.visit_type(&argument.ty);
                    names.bind(&argument.pat);
                }
            }
            names.visit_generics(&signature.generics);
            names.visit_return_type(&signature.output);
            if let Some(block) = block {
                names.visit_block(block);
            }
        });
    }

    // A condition that binds, as `if let` and `while let` do, with what it guards.
    fn guarded(&mut self, condition: &syn::Expr, guarded: &syn::Block) {
        match condition {
            syn::Expr::Let(binding) => {
                self.visit_expr(&binding.expr);
                self.scoped(|names| {
                    names.bind(&binding.pat);
                    names.visit_block(guarded);
                });
            }
            _ => {
                self.visit_expr(condition);
                self.visit_block(guarded);
            }
        }
    }
}

impl<'ast> Visit<'ast> for Names {
    fn visit_path(&mut self, path: &'ast syn::Path) {
        let local = path.leading_colon.is_none()
            && path.segments.len() == 1
            && self.bound(&path.segments[0].ident.to_string());
        if !local {
            let segments: Vec<String> = path
                .segments
                .iter()
                .map(|segment| segment.ident.to_string())
                .collect();
            self.references.extend(segments.iter().cloned());
            self.paths.insert(segments);
        }
        for segment in &path.segments {
            self.visit_path_arguments(&segment.arguments);
        }
    }

    // A macro's input is read as the expressions, or for `matches!` the pattern, it holds; tokens
    // that are neither name what they may.
    fn visit_macro(&mut self, node: &'ast syn::Macro) {
        self.visit_path(&node.path);
        if node.path.is_ident("matches") {
            if let Ok((value, pattern, guard)) = node.parse_body_with(matches_body) {
                self.visit_expr(&value);
                self.scoped(|names| {
                    names.bind(&pattern);
                    if let Some(guard) = &guard {
                        names.visit_expr(guard);
                    }
                });
                return;
            }
        }
        match node.parse_body_with(Punctuated::<syn::Expr, Token![,]>::parse_terminated) {
            Ok(arguments) => arguments
                .iter()
                .for_each(|argument| self.visit_expr(argument)),
            Err(_) => self.tokens(&node.tokens),
        }
    }

    fn visit_attribute(&mut self, _: &'ast syn::Attribute) {}

    fn visit_pat_ident(&mut self, node: &'ast syn::PatIdent) {
        let name = node.ident.to_string();
        if node.by_ref.is_none() && node.mutability.is_none() && node.subpat.is_none() {
            self.patterns.insert(name.clone());
        }
        if self.binding {
            if let Some(scope) = self.scopes.last_mut() {
                scope.insert(name);
            }
        }
        if let Some((_, pattern)) = &node.subpat {
            self.visit_pat(pattern);
        }
    }

    fn visit_item_fn(&mut self, node: &'ast syn::ItemFn) {
        self.function(&node.sig, Some(&node.block));
    }

    fn visit_impl_item_fn(&mut self, node: &'ast syn::ImplItemFn) {
        self.function(&node.sig, Some(&node.block));
    }

    fn visit_trait_item_fn(&mut self, node: &'ast syn::TraitItemFn) {
        self.function(&node.sig, node.default.as_ref());
    }

    fn visit_block(&mut self, node: &'ast syn::Block) {
        self.scoped(|names| visit::visit_block(names, node));
    }

    fn visit_local(&mut self, node: &'ast syn::Local) {
        // The bindings are seen only after the initializer and its else branch.
        if let Some(init) = &node.init {
            self.visit_expr(&init.expr);
            if let Some((_, diverge)) = &init.diverge {
                self.visit_expr(diverge);
            }
        }
        self.bind(&node.pat);
    }

    fn visit_pat_type(&mut self, node: &'ast syn::PatType) {
        self.visit_type(&node.ty);
        self.visit_pat(&node.pat);
    }

    fn visit_expr_closure(&mut self, node: &'ast syn::ExprClosure) {
        self.scoped(|names| {
            for input in &node.inputs {
                names.bind(input);
            }
            names.visit_return_type(&node.output);
            names.visit_expr(&node.body);
        });
    }

    fn visit_arm(&mut self, node: &'ast syn::Arm) {
        self.scoped(|names| {
            names.bind(&node.pat);
            if let Some((_, guard)) = &node.guard {
                names.visit_expr(guard);
            }
            names.visit_expr(&node.body);
        });
    }

    fn visit_expr_for_loop(&mut self, node: &'ast syn::ExprForLoop) {
        self.visit_expr(&node.expr);
        self.scoped(|names| {
            names.bind(&node.pat);
            names.visit_block(&node.body);
        });
    }

    fn visit_expr_if(&mut self, node: &'ast syn::ExprIf) {
        self.guarded(&node.cond, &node.then_branch);
        if let Some((_, otherwise)) = &node.else_branch {
            self.visit_expr(otherwise);
        }
    }

    fn visit_expr_while(&mut self, node: &'ast syn::ExprWhile) {
        self.guarded(&node.cond, &node.body);
    }

    fn visit_expr_let(&mut self, node: &'ast syn::ExprLet) {
        // A `let` outside an `if` or `while` condition binds for nothing that follows it.
        self.visit_expr(&node.expr);
        self.scoped(|names| names.bind(&node.pat));
    }
}
