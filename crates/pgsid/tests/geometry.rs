use bytes::BytesMut;
use pgsid::{Circle, Line, Lseg, Path, Point, Polygon, SqlError};
use postgres_types::{FromSql, ToSql, Type};

fn shown<T: ToString>(result: Result<T, SqlError>) -> String {
    match result {
        Ok(value) => format!("ok {}", value.to_string()),
        Err(error) => format!("{} {}", error.code(), error.message()),
    }
}

fn point(x: f64, y: f64) -> Point {
    Point::new(x, y)
}

// Each answer is PostgreSQL 18.1's for the same parts, or for the text of those it refuses.
#[test]
fn parts_make_a_value() {
    assert_eq!(point(f64::NAN, f64::INFINITY).to_string(), "(NaN,Infinity)");
    assert_eq!(point(-0.0, 1e-320).to_string(), "(-0,1e-320)");
    assert_eq!(
        Lseg::new(point(1.0, 1.0), point(0.0, 0.0)).to_string(),
        "[(1,1),(0,0)]"
    );
    let normalised = pgsid::Box::new(point(0.0, 3.0), point(2.0, 0.0));
    assert_eq!(normalised.to_string(), "(2,3),(0,0)");
    assert_eq!((normalised.high().x(), normalised.high().y()), (2.0, 3.0));
    assert_eq!((normalised.low().x(), normalised.low().y()), (0.0, 0.0));
    assert_eq!(
        pgsid::Box::new(point(1.0, 1.0), point(f64::NAN, 0.0)).to_string(),
        "(NaN,1),(1,0)"
    );
    for a in [0.0, 1e-7, 1e-6] {
        assert_eq!(
            shown(Line::new(a, 0.0, 1.0)),
            "22P02 invalid line specification: A and B cannot both be zero"
        );
    }
    let line = Line::new(1.1e-6, 0.0, 1.0).unwrap();
    assert_eq!(line.to_string(), "{1.1e-06,0,1}");
    assert_eq!((line.a(), line.b(), line.c()), (1.1e-6, 0.0, 1.0));
    assert_eq!(
        shown(Circle::new(point(0.0, 0.0), -1.0)),
        "22P02 invalid input syntax for type circle: \"<(0,0),-1>\""
    );
    for (radius, text) in [
        (0.0, "<(1,2),0>"),
        (f64::NAN, "<(1,2),NaN>"),
        (f64::INFINITY, "<(1,2),Infinity>"),
    ] {
        assert_eq!(
            Circle::new(point(1.0, 2.0), radius).unwrap().to_string(),
            text
        );
    }
    assert_eq!(
        shown(Path::new(vec![], false)),
        "22P02 invalid input syntax for type path: \"[]\""
    );
    assert_eq!(
        shown(Path::new(vec![], true)),
        "22P02 invalid input syntax for type path: \"()\""
    );
    assert_eq!(
        shown(Polygon::new(vec![])),
        "22P02 invalid input syntax for type polygon: \"()\""
    );
    assert_eq!(shown(Path::new(vec![point(0.0, 0.0)], false)), "ok [(0,0)]");
    assert_eq!(shown(Polygon::new(vec![point(0.0, 0.0)])), "ok ((0,0))");
}

#[test]
fn text_is_read_as_the_server_reads_it() {
    for (text, want) in [
        (" ( 1 , 2 ) ", "ok (1,2)"),
        ("(-0,1e-320)", "ok (-0,1e-320)"),
        (
            "(1e400,0)",
            "22003 \"1e400\" is out of range for type double precision",
        ),
        ("x", "22P02 invalid input syntax for type point: \"x\""),
        (
            "1\0",
            "22021 invalid byte sequence for encoding \"UTF8\": 0x00",
        ),
    ] {
        assert_eq!(shown(Point::parse(text)), want);
        assert_eq!(shown(text.parse::<Point>()), want);
    }
    assert_eq!(shown(Line::parse("[(0,0),(1,1)]")), "ok {1,-1,0}");
    assert_eq!(
        shown(Line::parse("(0,0),(0,0)")),
        "22P02 invalid line specification: must be two distinct points"
    );
    assert_eq!(shown(Lseg::parse("1,2,3,4")), "ok [(1,2),(3,4)]");
    assert_eq!(shown(pgsid::Box::parse("1,2,3,4")), "ok (3,4),(1,2)");
    assert_eq!(shown(Path::parse("(0,0),(1,1)")), "ok ((0,0),(1,1))");
    assert!(Path::parse("(0,0),(1,1)").unwrap().closed());
    assert_eq!(shown(Polygon::parse("(0,0),(1,1)")), "ok ((0,0),(1,1))");
    assert_eq!(shown(Circle::parse("1,2,3")), "ok <(1,2),3>");
}

#[test]
fn a_number_the_c_library_decides_is_unanswered() {
    for text in ["(0x1p3,0)", "(0,+nan)", "(0,nan(1))"] {
        let panicked = std::panic::catch_unwind(|| Point::parse(text)).unwrap_err();
        let message = panicked.downcast_ref::<String>().unwrap();
        assert!(message.starts_with("pgsid: point is unanswered: The server's C library"));
    }
}

#[test]
fn identity_is_that_of_the_bits() {
    let zero = point(0.0, 0.0);
    assert!(zero.is_identical(&zero));
    assert!(!zero.is_identical(&point(-0.0, 0.0)));
    assert!(!point(1.0, 1.0).is_identical(&point(1.0, 1.000_000_1)));
    assert!(point(f64::NAN, 0.0).is_identical(&point(f64::NAN, 0.0)));
    assert!(!point(f64::NAN, 0.0).is_identical(&point(-f64::NAN, 0.0)));
    let points = vec![zero, point(1.0, 1.0)];
    let open = Path::new(points.clone(), false).unwrap();
    assert!(open.is_identical(&open.clone()));
    assert!(!open.is_identical(&Path::new(points.clone(), true).unwrap()));
    let polygon = Polygon::new(points).unwrap();
    assert!(polygon.is_identical(&polygon.clone()));
    assert!(!polygon.is_identical(&Polygon::new(vec![zero]).unwrap()));
    assert!(!Line::new(1.0, 2.0, 3.0)
        .unwrap()
        .is_identical(&Line::new(2.0, 4.0, 6.0).unwrap()));
}

fn wire<T: ToSql + for<'a> FromSql<'a>>(value: &T, ty: &Type) -> (T, BytesMut) {
    let mut out = BytesMut::new();
    value.to_sql_checked(ty, &mut out).unwrap();
    (T::from_sql(ty, &out).unwrap(), out)
}

#[test]
fn the_wire_keeps_every_bit() {
    let odd = point(f64::from_bits(0xfff8_0000_0000_0001), -0.0);
    assert!(wire(&odd, &Type::POINT).0.is_identical(&odd));
    let line = Line::new(1.0, 0.300_000_000_000_000_04, 1e-320).unwrap();
    assert!(wire(&line, &Type::LINE).0.is_identical(&line));
    let lseg = Lseg::new(odd, point(1.0, 2.0));
    assert!(wire(&lseg, &Type::LSEG).0.is_identical(&lseg));
    let corners = pgsid::Box::new(odd, point(1.0, 2.0));
    assert!(wire(&corners, &Type::BOX).0.is_identical(&corners));
    let path = Path::new(vec![odd, odd], true).unwrap();
    let (read, bytes) = wire(&path, &Type::PATH);
    assert!(read.is_identical(&path));
    assert!(Path::from_sql(&Type::PATH, &bytes[..bytes.len() - 1]).is_err());
    assert!(Path::from_sql(&Type::PATH, &[1, 0x7f, 0xff, 0xff, 0xff]).is_err());
    let polygon = Polygon::new(vec![odd]).unwrap();
    assert!(wire(&polygon, &Type::POLYGON).0.is_identical(&polygon));
    assert!(odd
        .to_sql_checked(&Type::BOX, &mut BytesMut::new())
        .is_err());
}

// The server's functions make a circle of a negative radius, which its input refuses.
#[test]
fn a_circle_the_input_refuses_is_read_and_written_as_it_was_sent() {
    let mut raw = [0; 24];
    raw[16..].copy_from_slice(&(-1f64).to_be_bytes());
    let circle = Circle::from_sql(&Type::CIRCLE, &raw).unwrap();
    assert_eq!(circle.radius(), -1.0);
    assert_eq!(circle.center().x(), 0.0);
    assert_eq!(circle.to_string(), "<(0,0),-1>");
    assert_eq!(wire(&circle, &Type::CIRCLE).1, raw[..]);
}

#[test]
fn a_value_is_a_json_string_of_its_text() {
    let polygon = Polygon::new(vec![point(1.0, 2.0), point(3.0, 4.5)]).unwrap();
    let json = serde_json::to_string(&polygon).unwrap();
    assert_eq!(json, "\"((1,2),(3,4.5))\"");
    assert!(serde_json::from_str::<Polygon>(&json)
        .unwrap()
        .is_identical(&polygon));
    assert!(serde_json::from_str::<Polygon>("\"()\"").is_err());
    assert_eq!(format!("{polygon:?}"), "Polygon(((1,2),(3,4.5)))");
}
