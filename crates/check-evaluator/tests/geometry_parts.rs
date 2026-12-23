use pgsid_check_evaluator::pg_catalog::*;
use pgsid_check_evaluator::{
    make_circle_bits, make_point_value, BoxPayload, BoxValue, CirclePayload, CircleValue,
    LinePayload, LineValue, PathPayload, PathValue, PointPayload, PointValue, PolygonPayload,
    PolygonValue, TextValue,
};

type Refusal = (u32, String);
const INVALID: u32 = 3484946;

fn bits(value: f64) -> i64 {
    value.to_bits() as i64
}

fn pair(x: f64, y: f64) -> PointPayload {
    PointPayload {
        x: bits(x),
        y: bits(y),
        wire_known: true,
    }
}

fn text(value: TextValue) -> String {
    match value {
        TextValue::Value(text) => text,
        _ => panic!("a value has no text"),
    }
}

fn line(a: f64, b: f64, c: f64) -> Result<String, Refusal> {
    match line_from_parts(LinePayload {
        a: bits(a),
        b: bits(b),
        c: bits(c),
        wire_known: true,
    }) {
        LineValue::Error(error) => Err((error.state, error.message)),
        value => Ok(text(geometry_line_output_context(value, 1, true))),
    }
}

fn circle(x: f64, y: f64, radius: f64) -> Result<String, Refusal> {
    match circle_from_parts(CirclePayload {
        x: bits(x),
        y: bits(y),
        radius: bits(radius),
        wire_known: true,
    }) {
        CircleValue::Error(error) => Err((error.state, error.message)),
        value => Ok(text(geometry_circle_output_context(value, 1, true))),
    }
}

fn path(points: Vec<PointPayload>, closed: bool) -> Result<String, Refusal> {
    match path_from_parts(PathPayload { closed, points }) {
        PathValue::Error(error) => Err((error.state, error.message)),
        value => Ok(text(geometry_path_output_context(value, 1, true))),
    }
}

fn polygon(points: Vec<PointPayload>) -> Result<(String, String), Refusal> {
    match polygon_from_parts(PolygonPayload {
        points,
        bounds: BoxValue::Unknown,
    }) {
        PolygonValue::Error(error) => Err((error.state, error.message)),
        PolygonValue::Value(value) => {
            let bounds = text(geometry_box_output_context(value.bounds.clone(), 1, true));
            Ok((
                text(geometry_polygon_output_context(
                    PolygonValue::Value(value),
                    1,
                    true,
                )),
                bounds,
            ))
        }
        _ => panic!("a polygon is undecided"),
    }
}

fn refusal(message: &str) -> Refusal {
    (INVALID, message.to_owned())
}

#[test]
fn a_line_needs_a_direction() {
    let refused = refusal("invalid line specification: A and B cannot both be zero");
    for a in [0.0, -0.0, 1e-7, 1e-6, -1e-6, 5e-324] {
        assert_eq!(line(a, 0.0, 1.0), Err(refused.clone()), "{a}");
        assert_eq!(line(0.0, a, f64::NAN), Err(refused.clone()), "{a}");
        assert_eq!(line(a, a, 1.0), Err(refused.clone()), "{a}");
    }
    assert_eq!(line(1.1e-6, 0.0, 1.0), Ok("{1.1e-06,0,1}".to_owned()));
    assert_eq!(line(0.0, -1.1e-6, 1.0), Ok("{0,-1.1e-06,1}".to_owned()));
    assert_eq!(line(f64::NAN, 0.0, 1.0), Ok("{NaN,0,1}".to_owned()));
}

#[test]
fn a_circle_refuses_a_negative_radius_with_the_text_asked_for() {
    for (radius, shown) in [
        (-1.0, "-1"),
        (-5e-324, "-5e-324"),
        (f64::NEG_INFINITY, "-Infinity"),
    ] {
        assert_eq!(
            circle(0.5, -0.0, radius),
            Err(refusal(&format!(
                "invalid input syntax for type circle: \"<(0.5,-0),{shown}>\""
            )))
        );
    }
    for (radius, shown) in [
        (0.0, "0"),
        (-0.0, "-0"),
        (f64::NAN, "NaN"),
        (f64::INFINITY, "Infinity"),
    ] {
        assert_eq!(circle(1.0, 2.0, radius), Ok(format!("<(1,2),{shown}>")));
    }
    // A stored circle keeps the radius its input refuses.
    let stored = make_circle_bits(0, 0, bits(-1.0));
    assert_eq!(
        text(geometry_circle_output_context(stored, 1, true)),
        "<(0,0),-1>"
    );
}

#[test]
fn a_path_and_a_polygon_need_a_point() {
    assert_eq!(
        path(vec![], false),
        Err(refusal("invalid input syntax for type path: \"[]\""))
    );
    assert_eq!(
        path(vec![], true),
        Err(refusal("invalid input syntax for type path: \"()\""))
    );
    assert_eq!(
        polygon(vec![]),
        Err(refusal("invalid input syntax for type polygon: \"()\""))
    );
    assert_eq!(path(vec![pair(0.0, 0.0)], false), Ok("[(0,0)]".to_owned()));
    assert_eq!(path(vec![pair(0.0, 0.0)], true), Ok("((0,0))".to_owned()));
    assert_eq!(
        polygon(vec![pair(1.0, -0.0), pair(f64::NAN, 1e-320)]),
        Ok((
            "((1,-0),(NaN,1e-320))".to_owned(),
            "(NaN,1e-320),(1,-0)".to_owned()
        ))
    );
}

#[test]
fn a_box_of_two_points_is_normalised_with_nan_highest() {
    let made = |left: PointValue, right: PointValue| {
        let value = sql__pg_catalog__box__3i2n(left, right);
        assert!(matches!(
            &value,
            BoxValue::Value(BoxPayload {
                wire_known: true,
                ..
            })
        ));
        text(geometry_box_output_context(value, 1, true))
    };
    assert_eq!(
        made(make_point_value(0.0, 3.0), make_point_value(2.0, 0.0)),
        "(2,3),(0,0)"
    );
    assert_eq!(
        made(make_point_value(1.0, 1.0), make_point_value(f64::NAN, 0.0)),
        "(NaN,1),(1,0)"
    );
}

// The errors of the binary form, for the same rules.
#[test]
fn a_part_the_input_refuses_is_refused_in_binary_too() {
    let received = |state: u32, message: &str| (state, message.to_owned());
    let coordinates = |value: f64| CirclePayload {
        x: 0,
        y: 0,
        radius: bits(value),
        wire_known: true,
    };
    let CircleValue::Error(error) = circle_received(coordinates(-1.0)) else {
        panic!("a negative radius is received");
    };
    assert_eq!(
        (error.state, error.message),
        received(INVALID + 1, "invalid radius in external \"circle\" value")
    );
    assert!(matches!(
        circle_received(coordinates(f64::NAN)),
        CircleValue::Value(_)
    ));
    let LineValue::Error(error) = line_received(LinePayload {
        a: 0,
        b: 0,
        c: 0,
        wire_known: true,
    }) else {
        panic!("a line without a direction is received");
    };
    assert_eq!(
        (error.state, error.message),
        received(
            INVALID + 1,
            "invalid line specification: A and B cannot both be zero"
        )
    );
    for (state, message) in [
        match path_received(PathPayload {
            closed: true,
            points: vec![],
        }) {
            PathValue::Error(error) => (error.state, error.message),
            _ => panic!("a path without points is received"),
        },
        match polygon_received(PolygonPayload {
            points: vec![],
            bounds: BoxValue::Unknown,
        }) {
            PolygonValue::Error(error) => (error.state, error.message),
            _ => panic!("a polygon without points is received"),
        },
    ] {
        assert_eq!(state, INVALID + 1);
        assert!(message.starts_with("invalid number of points in external \"p"));
    }
}
