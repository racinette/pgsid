# Points, lines, segments, boxes, paths, polygons and circles

Files: `point_*.rs`, `line_*.rs`, `lseg_*.rs`, `box_*.rs`, `path_*.rs`, `polygon_*.rs`, `circle_*.rs`, `geometry_*.rs`

## Point

Point coordinates retain IEEE bits in immutable signed bigint carriers. A public point crosses
as its coordinates' payload, which nothing refuses. Construction and binary output preserve
SQL-coerced coordinate bits. Arithmetic retains coordinate values but marks computed NaN bit
patterns as unavailable; binary output defers for those payloads while geometric comparisons
remain definite. Distance scales its operands before squaring; arithmetic preserves each
floating-point overflow and underflow check. Geometric equality uses coordinate tolerances,
except that a NaN coordinate selects exact SQL floating equality for both coordinates. Typed
NULLs, domains, CASE and COALESCE share the point wrapper. Point text input accepts optional
parentheses, ASCII whitespace, comma-separated decimal coordinates, infinity and plain NaN.
Parse coordinates in order, preserving range errors before later syntax errors. Hexadecimal
coordinates and extended NaN spellings require a platform contract; oversized inputs defer
separately. Typed literals prepare before lazy branches; runtime casts retain branch laziness.
Unconstrained point-domain casts unwrap their catalog chain; domain enforcement remains a
separate coercion boundary. Geometric text output requires explicit floating rendering settings.
Run the point suites and survey position INSERT world.

## Line

Line coefficients retain signed IEEE carriers in immutable payloads. The constructor from parts
refuses a degenerate coefficient pair as text input does, and binary receive as the server's
does, by one rule. Equality compares proportional coefficients with checked floating arithmetic
and short-circuits unequal components; NaNs select exact SQL floating equality for every
coefficient. Orientation uses coefficient tolerances. Binary output preserves the original
coefficient bits. Typed NULLs, nested domains, CASE and COALESCE use the line wrapper. Run the
line foundation and raw write suites and the axis guide INSERT world.

Text input accepts coefficient triples and point pairs, sharing the geometric numeric tokenizer.
Coincident points return 22P02 during input and 22023 in the point constructor. Literal
preparation precedes lazy branches; runtime casts preserve branch laziness. Unconstrained domain
chains unwrap before input; enforced domains remain a separate coercion boundary. Computed NaN
coefficients retain semantic values and defer binary output; unused NaN coordinates do not
prevent a finite selected coefficient from retaining its exact bits. Hexadecimal and extended
NaN input forms require a platform contract.

Line relations use checked coefficient arithmetic and retain evaluation of intersection
coordinates even when the caller needs only a predicate. Identical or sufficiently parallel
lines have no unique intersection. Intersection coordinates normalize signed zero and mark
computed NaN bits unavailable. Line-to-line distance returns zero after a successful
intersection; parallel distance uses the coefficient ratio and first-line norm. Closest-point
projection constructs a perpendicular through the point, computes its intersection and distance,
and returns NULL when that distance is NaN.

## Line segment

Line segments retain both endpoints in their original order, including coincident endpoints.
Equality compares corresponding points; ordering compares lengths with geometric tolerance.
Midpoints preserve checked addition before division. Point-pair text decoding shares the
geometric grammar without line degeneracy checks. Run the line-segment and raw write suites and
the axis guide INSERT world.

Segment intersections promote supporting lines, check segment containment and snap matching
endpoints to their original carriers. Containment compares the triangle's distance sum without a
checked SQL addition. Closest-point searches preserve endpoint order, exact slope equality,
distinct NaN comparison rules and each reached distance error. Selecting a precise endpoint
recovers its binary representation when the other endpoint has unavailable NaN bits. Run the
segment operation suite and crossing/projection INSERT cases.

## Box

Box corners retain IEEE carriers without requiring canonical corner order. Stored expression
results may retain inverted bounds or a lower NaN coordinate. Input keeps the first corner on
coordinate ties; construction keeps the second. Area comparisons and corner identity use
distinct geometric semantics. Width, height, area and center preserve checked intermediate
arithmetic; center distance uses the geometric hypotenuse. Diagonal conversion retains corner
order. Computed NaNs keep semantic results and defer binary precision. Text accepts closed
point-pair grammar, rejecting open brackets before decoding coordinates. Unconstrained domains,
literal preparation and lazy casts use the geometric input boundary. Run the box and raw write
suites and region INSERTs.

Spatial relations use geometric tolerance, while point containment uses exact coordinate bounds.
Intersection and bounding union select coordinates without renormalizing the result. Addition
and subtraction preserve corner slots; complex multiplication and division reconstruct their
ordering. Closest-point searches retain boundary order and SQL floating selection. Segment
predicates and distances can skip the center calculation required by a closest-point request,
preserving different reached errors. Run the box operation suite and spatial, contact and
transform INSERT cases.

## Path

Paths retain an owned ordered point list and the open/closed flag. SQL equality and ordering
compare point counts; opening and closing copy the value without reordering points. Binary
output preserves individual coordinate carriers. Length includes the closing edge first for
closed paths; area returns NULL for open paths and preserves each checked floating operation.
Text input shares geometric number parsing and retains flat and delimited path forms. Raw query
parameters defer database coercion. Run path core, payload and write suites and route-plan
INSERT cases. The constructor from parts and binary receive refuse a path without points, each
with its own error.

## Path arithmetic

Path concatenation requires two open paths and appends their points in order; either closed
input produces SQL NULL. Check the stored count bound before extending the point list. Point
arithmetic transforms each vertex in order, retaining closure and the first reached floating
error. Original input snapshots retain their points. Computed NaNs retain shape information
while binary output defers. Run path operation and count-limit suites and route transform
INSERTs.

## Path distance

Path distances visit closing edges first and retain total floating minimum selection across all
reached segment distances. Point distance returns zero when an open path has no segments; a path
pair with no segment pair returns SQL NULL. NaN distance results preserve comparisons and defer
binary output because PostgreSQL-generated NaN bits require platform context. Preserve
argument-order errors in reversed overloads. Run path distance parity and route distance
INSERTs.

## Path containment

Path containment visits the initial distance even for a single-point open path; closed paths use
oriented ray crossings with tolerant axis tests and checked coordinate arithmetic. Intersection
rejects disjoint bounding boxes before visiting segment pairs, starting with closing edges.
Preserve short circuits, first reached errors and definite predicates for semantic NaNs. Run
path predicate parity and route membership/crossing INSERT cases.

## Polygon

Polygons own ordered points and cached bounding boxes. SQL-coerced inputs may carry exact
bounds; validate their extrema without replacing signed-zero bits. Missing bounds derive only
when extrema have unique precise bit patterns. Ambiguous bounds retain known non-NULL state and
binary length while their bytes defer. The constructor from parts computes the bounds as text
input does and refuses a polygon without points. Point count, polygon send, cyclic/reversed
geometric equality, closed-path conversion and point containment remain independent of that
cache. Fresh text/path constructors compute their own bounds; box conversion preserves its
corner-order tie behavior. Open path conversion returns 22023. Polygon text rejects open
delimiters before parsing coordinates. Run the polygon suites and survey parcel INSERT world for
runtime and public adapter parity.

## Circle

Circle centers and radii retain signed IEEE carriers, including negative radii produced by SQL
constructors, which public values can hold. Text input, the constructor from parts and binary
receive each reject one with its own error. Area comparisons use geometric tolerances and
checked radius-squared multiplication before multiplication by pi. Center and radius selection
recover precise finite components when another component has computed NaN bits.

Unconstrained domains, literals, runtime casts, typed NULLs, CASE and COALESCE share the circle
wrapper. Circle-to-box conversion preserves corner positions even when a negative radius inverts
their order. Relations compare checked center-to-edge arithmetic; circle containment uses
geometric tolerances while point containment uses exact distance bounds. Equality and inequality
can both be false for NaN areas. Distances clamp only negative results to zero. Translation
preserves radius bits; complex rotation and scaling reuse point arithmetic before scaling the
radius by the point norm. Run the circle and raw write suites and axis guide INSERT world.
