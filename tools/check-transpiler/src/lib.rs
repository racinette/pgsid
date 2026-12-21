// A JSON value written as `serde_json::json!` writes it, except that each value given by an
// expression is moved in: `json!` serializes it into a copy, and a node built of nodes would copy
// each subtree once for every node above it.
macro_rules! node {
    (null) => {
        serde_json::Value::Null
    };
    ([]) => {
        serde_json::Value::Array(Vec::new())
    };
    ([ $($elements:tt)+ ]) => {
        serde_json::Value::Array(node!(@array [] $($elements)+))
    };
    ({}) => {
        serde_json::Value::Object(serde_json::Map::new())
    };
    ({ $($entries:tt)+ }) => {{
        let mut object = serde_json::Map::new();
        node!(@object object $($entries)+);
        serde_json::Value::Object(object)
    }};
    ($value:expr) => {
        serde_json::Value::from($value)
    };
    (@array [$($done:expr,)*]) => {
        vec![$($done,)*]
    };
    (@array [$($done:expr,)*] null $(, $($rest:tt)*)?) => {
        node!(@array [$($done,)* node!(null),] $($($rest)*)?)
    };
    (@array [$($done:expr,)*] [$($inner:tt)*] $(, $($rest:tt)*)?) => {
        node!(@array [$($done,)* node!([$($inner)*]),] $($($rest)*)?)
    };
    (@array [$($done:expr,)*] {$($inner:tt)*} $(, $($rest:tt)*)?) => {
        node!(@array [$($done,)* node!({$($inner)*}),] $($($rest)*)?)
    };
    (@array [$($done:expr,)*] $next:expr $(, $($rest:tt)*)?) => {
        node!(@array [$($done,)* node!($next),] $($($rest)*)?)
    };
    (@object $object:ident) => {};
    (@object $object:ident $key:literal : null $(, $($rest:tt)*)?) => {
        $object.insert(String::from($key), node!(null));
        node!(@object $object $($($rest)*)?);
    };
    (@object $object:ident $key:literal : [$($inner:tt)*] $(, $($rest:tt)*)?) => {
        $object.insert(String::from($key), node!([$($inner)*]));
        node!(@object $object $($($rest)*)?);
    };
    (@object $object:ident $key:literal : {$($inner:tt)*} $(, $($rest:tt)*)?) => {
        $object.insert(String::from($key), node!({$($inner)*}));
        node!(@object $object $($($rest)*)?);
    };
    (@object $object:ident $key:literal : $value:expr $(, $($rest:tt)*)?) => {
        $object.insert(String::from($key), node!($value));
        node!(@object $object $($($rest)*)?);
    };
}

mod ast_json;
mod checked_item;
mod facts;
mod inferred;
mod outline;
mod source_graph;
mod surface;
mod syntax;
mod validate;

pub fn parse_ast(source: &str) -> Result<String, String> {
    ast_json::parse(source)
}

// Values a request is done with. A wasm instance serves one request and is then dropped with its
// memory, so there they are left to it rather than freed one by one.
pub(crate) fn discard<T>(value: T) {
    if cfg!(target_arch = "wasm32") {
        std::mem::forget(value);
    }
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use std::cell::RefCell;

    thread_local! {
        static BUFFERS: RefCell<(Vec<u8>, Vec<u8>)> = RefCell::new((Vec::new(), Vec::new()));
    }

    #[no_mangle]
    pub extern "C" fn alloc(size: u32) -> u32 {
        BUFFERS.with(|buffers| {
            let mut buffers = buffers.borrow_mut();
            buffers.0.resize(size as usize, 0);
            if size == 0 {
                0
            } else {
                buffers.0.as_mut_ptr() as u32
            }
        })
    }

    #[no_mangle]
    pub extern "C" fn parse() -> u32 {
        BUFFERS.with(|buffers| {
            let mut buffers = buffers.borrow_mut();
            let result = std::str::from_utf8(&buffers.0)
                .map_err(|error| error.to_string())
                .and_then(super::parse_ast);
            match result {
                Ok(ast) => {
                    buffers.1 = ast.into_bytes();
                    0
                }
                Err(error) => {
                    buffers.1 = error.into_bytes();
                    1
                }
            }
        })
    }

    #[no_mangle]
    pub extern "C" fn output_ptr() -> u32 {
        BUFFERS.with(|buffers| {
            let buffers = buffers.borrow();
            if buffers.1.is_empty() {
                0
            } else {
                buffers.1.as_ptr() as u32
            }
        })
    }

    #[no_mangle]
    pub extern "C" fn output_len() -> u32 {
        BUFFERS.with(|buffers| buffers.borrow().1.len() as u32)
    }

    #[no_mangle]
    pub extern "C" fn dispose() {
        BUFFERS.with(|buffers| {
            let mut buffers = buffers.borrow_mut();
            buffers.0.clear();
            buffers.1.clear();
        });
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    #[test]
    fn a_node_is_the_value_json_writes() {
        let child = json!({ "kind": "path", "segments": ["a", "b"] });
        let names = vec!["x".to_string(), "y".to_string()];
        let missing: Option<String> = None;
        let present = Some("z".to_string());
        let elements: Vec<Value> = vec![json!(1), json!("two")];
        assert_eq!(
            node!({
                "kind": "call",
                "child": child.clone(),
                "nested": { "inner": [child.clone(), null, { "deep": true }], "empty": [] },
                "names": names.clone(),
                "name": names[0].as_str(),
                "missing": missing.clone(),
                "present": present.clone(),
                "elements": elements.clone(),
                "count": 3usize,
                "negative": -4i64,
                "ratio": 0.5,
                "none": null,
            }),
            json!({
                "kind": "call",
                "child": child,
                "nested": { "inner": [child, null, { "deep": true }], "empty": [] },
                "names": names,
                "name": names[0],
                "missing": missing,
                "present": present,
                "elements": elements,
                "count": 3usize,
                "negative": -4i64,
                "ratio": 0.5,
                "none": null,
            })
        );
        assert_eq!(node!([]), json!([]));
        assert_eq!(node!({}), json!({}));
    }
}
