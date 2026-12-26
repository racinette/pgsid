import { must } from '../../packages/runtime/src/pg/must.js'
import { textValueSuite, type TextValueModule } from './text-value-suite.js'
import { compositeOf } from '../support/typescript-composites.js'

// Coordinates a decimal rendering could lose, of every kind the server reads, and those it refuses.
const coordinates = [
  '1',
  '-0',
  '0.30000000000000004',
  '1e-320',
  '4.9e-324',
  '1.7976931348623157e308',
  'NaN',
  'nan',
  'Infinity',
  '-inf',
  '.5',
  '1e400',
  '1e-400',
  '',
  '1x',
  '١',
]
// The texts of a type of `count` coordinates, one of which takes each value in turn.
const each = (write: (at: (index: number) => string) => string, count: number): string[] =>
  coordinates.map((coordinate, turn) =>
    write((index) => (index === turn % count ? coordinate : String(index + 1))),
  )
const points = (at: (index: number) => string): string => `(${at(0)},${at(1)}),(${at(2)},${at(3)})`
const shaped = [
  '',
  '()',
  '[]',
  '(0,0)',
  '((0,0))',
  '[(0,0)]',
  '(0,0),(1,1)',
  '((0,0),(1,1))',
  '[(0,0),(1,1)]',
  '[(0,0),(1,1)',
  '1,2,3,4',
  '1,2,3',
  ' ( ( 0 , 0 ) , ( 1 , 1 ) ) ',
  '((0,0),(1,1)) x',
  '((0,0),(0,1),(1,1),(1,0))',
]
const read = (name: string, text: string) => (pg: TextValueModule) =>
  must(pg[`parse${name}`]!(text))
const column = (name: string, text: string) => ({
  typescript: read(name, text),
  go: `pgsid.MustParse${name}("${text}")`,
  rust: `pgsid::${name}::parse("${text}").unwrap()`,
})
textValueSuite({
  name: 'geometry',
  identical: true,
  types: [
    {
      name: 'point',
      texts: [
        ...each((at) => `(${at(0)},${at(1)})`, 2),
        ' ( 1 , 2 ) ',
        '1,2',
        '((1,2))',
        '(1,2',
        '(1;2)',
        '(1,2) x',
        '(1,2,3)',
      ],
    },
    {
      name: 'line',
      texts: [
        ...each((at) => `{${at(0)},${at(1)},${at(2)}}`, 3),
        '{0,0,1}',
        '{1e-7,0,1}',
        '{1e-6,0,1}',
        '{1.1e-6,0,1}',
        '{NaN,0,1}',
        '[(0,0),(1,1)]',
        '(0,0),(0,0)',
        '(0,0),(0,1)',
        '{1,2}',
        '{1,2,3',
      ],
    },
    { name: 'lseg', texts: [...each((at) => `[${points(at)}]`, 4), ...shaped] },
    {
      name: 'box',
      texts: [...each(points, 4), ...shaped, '(0,3),(2,0)', '(1,1),(NaN,0)', '(0,0),(-0,1)'],
    },
    { name: 'path', texts: [...each((at) => `[${points(at)}]`, 4), ...shaped] },
    { name: 'polygon', texts: [...each((at) => `(${points(at)})`, 4), ...shaped] },
    {
      name: 'circle',
      texts: [
        ...each((at) => `<(${at(0)},${at(1)}),${at(2)}>`, 3),
        '<(0,0),-1>',
        '<(0,0),-0>',
        '<(0,0),0>',
        '<(0,0),NaN>',
        '<(0,0),Infinity>',
        '1,2,3',
        '((1,2),3)',
        '<(1,2),3',
        '<1,2,3>',
      ],
    },
  ].map((type) => {
    const pascal = type.name.replace(/^./u, (letter) => letter.toUpperCase())
    return { ...type, module: 'pg/geometry', type: pascal, parse: `parse${pascal}` }
  }),
  schema: `CREATE DOMAIN near AS point CONSTRAINT near_origin CHECK (VALUE <@ box '(10,10),(-10,-10)');
CREATE TYPE drawing AS (
  spot point, edge line, piece lseg, frame box, route path, area polygon, ring circle
);
CREATE TABLE held (
  n int PRIMARY KEY,
  spot point,
  edge line,
  piece lseg,
  frame box,
  route path,
  area polygon,
  ring circle,
  spots point[],
  frames box[],
  kept near,
  drawing drawing,
  CONSTRAINT held_spot CHECK (spot <@ circle '<(0,0),5>'),
  CONSTRAINT held_edge CHECK (NOT ?| edge),
  CONSTRAINT held_piece CHECK (length(piece) < 10),
  CONSTRAINT held_frame CHECK (area(frame) < 100),
  CONSTRAINT held_route CHECK (npoints(route) < 4 AND isopen(route)),
  CONSTRAINT held_area CHECK (npoints(area) >= 3),
  CONSTRAINT held_ring CHECK (radius(ring) <= 10),
  CONSTRAINT held_frames CHECK (area(frames[1]) < 100),
  CONSTRAINT held_drawing CHECK (radius((drawing).ring) <= 10)
);
`,
  columns: {
    spot: column('Point', '(0.30000000000000004,-0)'),
    edge: column('Line', '{0.5,-1,1.1e-06}'),
    piece: column('Lseg', '[(1,1),(0,0)]'),
    frame: column('Box', '(2,3),(0,0)'),
    route: column('Path', '[(0,0),(1,1e-320)]'),
    area: column('Polygon', '((0,0),(0,1),(1,0))'),
    ring: column('Circle', '<(Infinity,1),0>'),
    spots: {
      typescript: (pg) => [read('Point', '(1,2)')(pg), null],
      go: 'pgsid.MustNewArray1([]pgsid.Null[pgsid.Point]{some(pgsid.NewPoint(1, 2)), {}})',
      rust: 'PgArray::new(vec![Some(Point::new(1.0, 2.0)), None]).unwrap()',
    },
    frames: {
      typescript: (pg) => [read('Box', '(3,4),(1,2)')(pg), null, read('Box', '(1,1),(0,0)')(pg)],
      go: 'pgsid.MustNewArray1([]pgsid.Null[pgsid.Box]{some(pgsid.NewBox(pgsid.NewPoint(1, 2), pgsid.NewPoint(3, 4))), {}, some(pgsid.MustParseBox("1,1,0,0"))})',
      rust: 'PgArray::new(vec![Some(pgsid::Box::new(Point::new(1.0, 2.0), Point::new(3.0, 4.0))), None, Some(pgsid::Box::parse("1,1,0,0").unwrap())]).unwrap()',
    },
    kept: {
      ...column('Point', '(1,2)'),
      go: 'public.MustNewNear(pgsid.NewPoint(1, 2))',
      rust: 'Near::new(Point::new(1.0, 2.0)).unwrap()',
      domain: 'Near',
    },
    drawing: {
      typescript: (pg) =>
        compositeOf('public.drawing', ['spot', 'edge', 'piece', 'frame', 'route', 'area', 'ring'], {
          spot: read('Point', '(1,2)')(pg),
          edge: read('Line', '{1,2,3}')(pg),
          piece: read('Lseg', '1,2,3,4')(pg),
          frame: read('Box', '1,2,3,4')(pg),
          route: read('Path', '((1,2))')(pg),
          area: read('Polygon', '((1,2))')(pg),
          ring: read('Circle', '1,2,3')(pg),
        }),
      go: 'public.NewDrawing(public.DrawingFields{Spot: some(pgsid.NewPoint(1, 2)), Edge: some(pgsid.MustNewLine(1, 2, 3)), Piece: some(pgsid.NewLseg(pgsid.NewPoint(1, 2), pgsid.NewPoint(3, 4))), Frame: some(pgsid.MustParseBox("1,2,3,4")), Route: some(pgsid.MustNewPath([]pgsid.Point{pgsid.NewPoint(1, 2)}, true)), Area: some(pgsid.MustNewPolygon([]pgsid.Point{pgsid.NewPoint(1, 2)})), Ring: some(pgsid.MustNewCircle(pgsid.NewPoint(1, 2), 3))})',
      rust: 'Drawing::new(DrawingFields { spot: Some(Point::new(1.0, 2.0)), edge: Some(Line::new(1.0, 2.0, 3.0).unwrap()), piece: Some(Lseg::new(Point::new(1.0, 2.0), Point::new(3.0, 4.0))), frame: Some(pgsid::Box::parse("1,2,3,4").unwrap()), route: Some(Path::new(vec![Point::new(1.0, 2.0)], true).unwrap()), area: Some(Polygon::new(vec![Point::new(1.0, 2.0)]).unwrap()), ring: Some(Circle::new(Point::new(1.0, 2.0), 3.0).unwrap()) })',
    },
  },
  judged: [
    ['spot', 'Point', '(3,4)'],
    ['spot', 'Point', '(4,4)'],
    ['spot', 'Point', '(NaN,0)'],
    ['edge', 'Line', '{1,-1,0}'],
    ['edge', 'Line', '{1,0,-3}'],
    ['piece', 'Lseg', '[(0,0),(3,4)]'],
    ['piece', 'Lseg', '[(0,0),(6,8)]'],
    ['frame', 'Box', '(0,0),(9,9)'],
    ['frame', 'Box', '(0,0),(11,10)'],
    ['frame', 'Box', '(0,0),(1e200,1e200)'],
    ['route', 'Path', '[(0,0),(1,1)]'],
    ['route', 'Path', '((0,0),(1,1))'],
    ['area', 'Polygon', '((0,0),(0,1),(1,0))'],
    ['area', 'Polygon', '((0,0),(0,1))'],
    ['ring', 'Circle', '<(1,1),10>'],
    ['ring', 'Circle', '<(1,1),10.5>'],
    ['kept', 'Point', '(10,10)'],
    ['kept', 'Point', '(11,10)'],
  ],
  mistaken: [
    [
      'its parts are no point',
      'export const parts: InsertHeldParams = { ...row, spot: { x: 1, y: 2 } }',
    ],
    ['a text is no point', "export const text: InsertHeldParams = { ...row, spot: '(1,2)' }"],
    [
      'an lseg is no box',
      'export const piece: InsertHeldParams = { ...row, frame: pg.lseg(pg.point(1, 2), pg.point(3, 4)) }',
    ],
    [
      'a line may be refused',
      'export const edge: InsertHeldParams = { ...row, edge: pg.line(1, 2, 3) }',
    ],
    ['a coordinate is a number', "pg.point('1', 2)"],
    ['a path tells whether it is closed', 'pg.path([pg.point(1, 2)])'],
    ['a point has no equality', 'pg.point(1, 2).equals(pg.point(1, 2))'],
    ['no order', 'pg.point(1, 2).compare(pg.point(1, 2))'],
    ['and no key', 'pg.point(1, 2).key()'],
  ],
  comparable: false,
  adapters: {
    checkRustPoint: '_checkRustGeometry.wrapPoint(',
    checkRustLine: '_checkRustGeometry.wrapLine(',
    checkRustLseg: '_checkRustGeometry.wrapLseg(',
    checkRustBox: '_checkRustGeometry.wrapBox(',
    checkRustPath: '_checkRustGeometry.wrapPath(',
    checkRustPolygon: '_checkRustGeometry.wrapPolygon(',
    checkRustCircle: '_checkRustGeometry.wrapCircle(',
  },
})
