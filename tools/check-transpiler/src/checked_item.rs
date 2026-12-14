use proc_macro2::Span;
use std::cell::RefCell;
use syn::spanned::Spanned;

thread_local! {
    static CHECKED: RefCell<Option<(String, usize, usize)>> = const { RefCell::new(None) };
}

// Each per-item pass records the item it reaches and clears the record when it finishes, so after
// a rejection the record names the item that failed, and is empty when a check over the whole
// graph failed.
pub(crate) fn enter(item: &syn::Item) {
    let name = match item {
        syn::Item::Const(node) => node.ident.to_string(),
        syn::Item::Struct(node) => node.ident.to_string(),
        syn::Item::Enum(node) => node.ident.to_string(),
        syn::Item::Fn(node) => node.sig.ident.to_string(),
        _ => String::new(),
    };
    let start = first_token_span(item).start();
    CHECKED.with(|checked| *checked.borrow_mut() = Some((name, start.line, start.column + 1)));
}

// Where an item's span starts: at its first token, which is read here rather than from the span of
// the whole item, since that prints the item to tokens on every pass that enters it.
fn first_token_span(item: &syn::Item) -> Span {
    let (attrs, vis, keyword) = match item {
        syn::Item::Const(node) => (&node.attrs, &node.vis, node.const_token.span),
        syn::Item::Struct(node) => (&node.attrs, &node.vis, node.struct_token.span),
        syn::Item::Enum(node) => (&node.attrs, &node.vis, node.enum_token.span),
        syn::Item::Fn(node) => {
            let sig = &node.sig;
            let keyword = sig
                .constness
                .map(|token| token.span)
                .or(sig.asyncness.map(|token| token.span))
                .or(sig.unsafety.map(|token| token.span))
                .or(sig.abi.as_ref().map(|abi| abi.extern_token.span))
                .unwrap_or(sig.fn_token.span);
            (&node.attrs, &node.vis, keyword)
        }
        _ => return item.span(),
    };
    if let Some(attr) = attrs
        .iter()
        .find(|attr| matches!(attr.style, syn::AttrStyle::Outer))
    {
        return attr.pound_token.spans[0];
    }
    match vis {
        syn::Visibility::Public(token) => token.span,
        syn::Visibility::Restricted(restricted) => restricted.pub_token.span,
        syn::Visibility::Inherited => keyword,
    }
}

pub(crate) fn leave() {
    CHECKED.with(|checked| *checked.borrow_mut() = None);
}

// The name, line and column of the item the last rejection stopped at.
pub(crate) fn take() -> Option<(String, usize, usize)> {
    CHECKED.with(|checked| checked.borrow_mut().take())
}

pub(crate) fn current() -> Option<String> {
    CHECKED.with(|checked| checked.borrow().as_ref().map(|(name, _, _)| name.clone()))
}

#[cfg(test)]
mod tests {
    use super::first_token_span;
    use syn::spanned::Spanned;

    #[test]
    fn an_item_starts_where_its_whole_span_starts() {
        let file = syn::parse_file(
            "fn plain() {}\n  pub fn public() {}\npub(crate) fn crate_only() {}\n\
             #[inline]\npub fn attributed() {}\n/// documented\nconst fn constant() {}\n\
             unsafe fn unsafe_one() {}\nextern \"C\" fn external() {}\nasync fn later() {}\n\
             pub const LIMIT: usize = 1;\n#[derive(Clone)]\npub struct Record { value: i32 }\n\
             enum Choice { One }\nstruct Unit;\nuse std::fmt;\n",
        )
        .unwrap();
        for item in &file.items {
            assert_eq!(first_token_span(item).start(), item.span().start());
        }
    }
}
