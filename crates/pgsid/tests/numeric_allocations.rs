use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use bytes::BytesMut;
use pgsid::evaluator::checkruntime::NumericValue;
use pgsid::Numeric;
use postgres_types::{FromSql, ToSql, Type};

thread_local! {
    static ALLOCATED: Cell<usize> = const { Cell::new(0) };
}

struct Counting;

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        ALLOCATED.with(|bytes| bytes.set(bytes.get() + layout.size()));
        System.alloc(layout)
    }
    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        System.dealloc(pointer, layout)
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

fn allocated<T>(step: impl FnOnce() -> T) -> (usize, T) {
    let before = ALLOCATED.with(Cell::get);
    let value = step();
    (ALLOCATED.with(Cell::get) - before, value)
}

// The text of 1e131071 has 131072 characters and its wire form ten bytes, so a step that built or
// read the text would allocate many times what these may.
#[test]
fn decoding_wrapping_and_encoding_build_no_text() {
    let sent = [0, 1, 0x7f, 0xff, 0, 0, 0, 0, 0x03, 0xe8];
    let (decoding, value) = allocated(|| Numeric::from_sql(&Type::NUMERIC, &sent).unwrap());
    let (encoding, out) = allocated(|| {
        let mut out = BytesMut::new();
        value.to_sql(&Type::NUMERIC, &mut out).unwrap();
        out
    });
    assert_eq!(&out[..], &sent[..]);
    let (wrapping, back) = allocated(|| match pgsid::wrap::numeric(&value) {
        NumericValue::Value(payload) => pgsid::unwrap::numeric(payload),
        _ => panic!("a wrapped numeric is a value"),
    });
    let (reading, _) = allocated(|| (value.sign(), value.scale(), value.is_integer(), value.is_nan()));
    let (ordering, order) = allocated(|| (value.cmp(&back), value == back));
    assert_eq!(order, (std::cmp::Ordering::Equal, true));
    for (step, bytes) in [
        ("decoding", decoding),
        ("encoding", encoding),
        ("wrapping", wrapping),
        ("reading", reading),
        ("ordering", ordering),
    ] {
        assert!(bytes < 4096, "{step} allocated {bytes} bytes");
    }
    let (formatting, text) = allocated(|| value.to_string());
    assert_eq!(text.len(), 131072);
    assert!(formatting >= 131072);
}
