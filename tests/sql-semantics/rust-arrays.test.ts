import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'
import { servePglite } from '../support/pglite-server.js'
import {
  arrayQueries as queries,
  arraySchema as schema,
  thingColumns,
} from '../support/array-project.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'

// Arrays with the dimension counts their columns declare: stored as arrays of that many dimensions, read
// back the same with their lower bounds, and an array of another count refused.
const main = `mod db;
mod queries {
    pub mod arrays;
}

use db::pgsid::{
    Array1Or2, ArrayDimension, ArrayNulls, Bound, Box as PgBox, Client, Int2vector, Int4Multirange, Int4Range, Json, Jsonb, Numeric, Date, Aclitem,
    OrderedElement, ParsedElement, PgArray, Point, Settings, SqlError, Regclass,
};
use db::public::{Corner, Digit, Grids, Held, Label, Layers, Level, Little, Matrix, Pair, PairFields, Positive, Size, Span, Tags, Things};
use queries::arrays::{add_plot, bound, grid, plot, regrid, AddPlotParams, BoundParams, GridParams, PlotParams, RegridParams};

type Failures = Vec<String>;
type Db = tokio_postgres::Client;

fn check<T: PartialEq + std::fmt::Debug>(failures: &mut Failures, name: &str, actual: T, expected: T) {
    if actual != expected {
        failures.push(format!("{name}: {actual:?} is not {expected:?}"));
    }
}
fn some(list: &[i32]) -> Vec<Option<i32>> {
    list.iter().copied().map(Some).collect()
}

async fn grids(failures: &mut Failures, client: &Client<Db>, settings: &Settings) {
    let cube = PgArray::text(settings, vec![vec![vec![Some("a".to_owned())], vec![None]]]).unwrap();
    let cases = vec![
        (
            Grids {
                id: 1,
                one: Some(PgArray::new(vec![Some(1), None]).unwrap()),
                two: Some(PgArray::new(vec![vec![Some(1), Some(2)], vec![Some(3), None]]).unwrap()),
                either: Some(Array1Or2::D2(PgArray::new(vec![some(&[5]), some(&[6])]).unwrap())),
                cube: Some(cube),
            },
            ["{1,NULL}", "{{1,2},{3,NULL}}", "{{5},{6}}", "{{{a},{NULL}}}"],
        ),
        (
            Grids {
                id: 2,
                one: Some(PgArray::new(vec![]).unwrap()),
                two: Some(PgArray::of(vec![ArrayDimension::new(0, 1), ArrayDimension::new(-4, 2)], some(&[1, 2])).unwrap()),
                either: Some(Array1Or2::D1(PgArray::new(some(&[7])).unwrap())),
                cube: Some(PgArray::text(settings, vec![]).unwrap()),
            },
            ["{}", "[0:0][-4:-3]={{1,2}}", "{7}", "{}"],
        ),
    ];
    for (row, expected) in cases {
        client
            .execute("INSERT INTO grids VALUES ($1, $2, $3, $4, $5)", &[&row.id, &row.one, &row.two, &row.either, &row.cube])
            .await
            .unwrap();
        let select = "SELECT one::text, two::text, either::text, cube::text FROM grids WHERE id = $1";
        let stored = client.query_one(select, &[&row.id]).await.unwrap();
        let read = Grids::from_row(client, &client.query_one("SELECT * FROM grids WHERE id = $1", &[&row.id]).await.unwrap()).unwrap();
        for (index, expected) in expected.into_iter().enumerate() {
            check(failures, "stored", stored.get(index), expected);
        }
        let printed = [
            read.one.as_ref().unwrap().to_string(),
            read.two.as_ref().unwrap().to_string(),
            read.either.as_ref().unwrap().to_string(),
            read.cube.as_ref().unwrap().to_string(),
        ];
        check(failures, "printed", printed, expected.map(str::to_owned));
        check(failures, "read back", &read, &row);
        // What was read is written again with its bounds.
        let again = "SELECT $1::int4[]::text, $2::int4[]::text";
        let again = client.query_one(again, &[&read.two, &read.either]).await.unwrap();
        check(failures, "sent again", (again.get(0), again.get(1)), (expected[1], expected[2]));
    }
    // A query's columns and parameters have the counts of the columns they are.
    regrid(client, &RegridParams { either: Some(Array1Or2::D2(PgArray::new(vec![some(&[8, 9])]).unwrap())), two: None, id: Some(2) }).await.unwrap();
    let row = grid(client, &GridParams { id: Some(2) }).await.unwrap().unwrap();
    check(failures, "query", (row.two.is_none(), row.either.map(|either| either.to_string())), (true, Some("{{8,9}}".to_owned())));
    // The array of a column has its collation, and a computed one has none known.
    let row = grid(client, &GridParams { id: Some(1) }).await.unwrap().unwrap();
    check(failures, "collated", row.cube == row.cube.clone(), true);
    let computed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| row.computed == row.computed.clone()));
    check(failures, "computed", computed.is_err(), true);
    // An array of a count the column does not declare is an error naming the mapping.
    client.get_ref().batch_execute("INSERT INTO grids (id, two) VALUES (3, '{1,2}')").await.unwrap();
    let row = client.query_one("SELECT * FROM grids WHERE id = 3", &[]).await.unwrap();
    let error = Grids::from_row(client, &row).unwrap_err();
    let cause = std::error::Error::source(&error).unwrap().to_string();
    check(failures, "undeclared", cause.as_str(), "array has 1 dimensions, but its column is declared to have [2]");
}

// A domain over an array has the counts its note or its CHECK leaves, whichever way its values go.
async fn plots(failures: &mut Failures, client: &Client<Db>) {
    let matrix = Matrix::new(PgArray::new(vec![some(&[1, 2]), some(&[3, 4])]).unwrap());
    let layers = Layers::new(Array1Or2::D2(PgArray::new(vec![some(&[5]), some(&[6])]).unwrap())).unwrap();
    let many = PgArray::new(vec![Some(matrix.clone()), None]).unwrap();
    add_plot(client, &AddPlotParams { id: 1, m: Some(matrix.clone()), l: Some(layers.clone()), many: Some(many.clone()) }).await.unwrap();
    let row = plot(client, &PlotParams { id: Some(1) }).await.unwrap().unwrap();
    check(failures, "a matrix", &row.m, &Some(matrix.clone()));
    check(failures, "layers", &row.l, &Some(layers));
    check(failures, "matrices", &row.many, &Some(many));
    let beneath: Option<PgArray<i32, 2>> = row.beneath;
    check(failures, "beneath", beneath.map(|value| value.to_string()), Some("{{1,2},{3,4}}".to_owned()));
    let sliced: Option<Array1Or2<i32>> = row.sliced;
    check(failures, "sliced", sliced.map(|value| value.to_string()), Some("{{5}}".to_owned()));
}

${rustDecoded}
fn numeric(text: &str) -> Numeric {
    Numeric::parse(text).unwrap()
}
fn label(settings: &Settings, text: &str) -> Option<Label> {
    Some(Label::new(settings, text.to_owned()).unwrap())
}

async fn things(failures: &mut Failures, client: &Client<Db>, settings: &Settings) {
    let words = |list: &[&str]| PgArray::text_with_collation(settings, list.iter().map(|word| Some((*word).to_owned())).collect(), &db::pgsid::Collation::C).unwrap();
    let corner = |x: f64| Some(Corner::new(PgBox::new(Point::new(x, x), Point::new(0.0, 0.0))));
    let row = Things {
        id: 1,
        levels: Some(PgArray::new(vec![Some(Level::High), None, Some(Level::AB)]).unwrap()),
        digits: Some(PgArray::try_from(vec![Digit::new(1).unwrap(), Digit::new(9).unwrap()]).unwrap()),
        sizes: Some(PgArray::text(settings, vec![Some(Size::Small), None]).unwrap()),
        labels: Some(PgArray::text(settings, vec![label(settings, "NULL"), label(settings, "é"), label(settings, "a,b")]).unwrap()),
        corners: Some(PgArray::new(vec![corner(1.0), None, corner(2.0)]).unwrap()),
        tag: Some(Tags::new(words(&["x", "y z"]))),
        pairs: Some(
            PgArray::new(vec![
                Some(Pair::new(settings, PairFields { n: Some(Digit::new(3).unwrap()), a_word: Some("a (b), \\"c\\"".to_owned()), words: Some(words(&["w"])) }).unwrap()),
                Some(Pair::new(settings, PairFields { n: Some(Digit::new(4).unwrap()), a_word: None, words: None }).unwrap()),
                None,
            ])
            .unwrap(),
        ),
        spans: Some(
            PgArray::new(vec![
                Some(Span::new(Bound::Included(numeric("1.5")), Bound::Excluded(numeric("3"))).unwrap()),
                Some(Span::EMPTY),
                None,
            ])
            .unwrap(),
        ),
        multi: Some(
            PgArray::new(vec![Some(Int4Multirange::new(vec![Int4Range::new(Bound::Included(1), Bound::Excluded(2)).unwrap()])), Some(Int4Multirange::new(vec![]))])
                .unwrap(),
        ),
        names: Some(PgArray::name(settings, vec![Some("n".repeat(70)), None]).unwrap()),
        padded: Some(PgArray::bpchar(settings, vec![Some("ab ".to_owned())]).unwrap()),
        dates: Some(PgArray::try_from(vec![Date::new(2024, 2, 29).unwrap()]).unwrap()),
        documents: Some(PgArray::new(vec![Some(Jsonb::parse(settings, "{\\"a\\": [1, null]}").unwrap()), None]).unwrap()),
        numbers: Some(PgArray::try_from(vec![numeric("1.50"), numeric("NaN")]).unwrap()),
    };
    let insert = "INSERT INTO things VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)";
    macro_rules! insert {
        ($id:expr, $row:expr) => {
            client
                .execute(
                    insert,
                    &[
                        &$id, &$row.levels, &$row.digits, &$row.sizes, &$row.labels, &$row.corners, &$row.tag, &$row.pairs, &$row.spans,
                        &$row.multi, &$row.names, &$row.padded, &$row.dates, &$row.documents, &$row.numbers,
                    ],
                )
                .await
                .unwrap()
        };
    }
    insert!(1, row);
    let columns = "${thingColumns}";
    let texts = columns.split(", ").map(|column| format!("{column}::text")).collect::<Vec<_>>().join(", ");
    let stored = client.query_one(&format!("SELECT {texts} FROM things WHERE id = 1"), &[]).await.unwrap();
    let raw = client.query_one("SELECT * FROM things WHERE id = 1", &[]).await.unwrap();
    let read = Things::from_row(client, &raw).unwrap();
    macro_rules! texts {
        ($row:expr) => {
            [
                $row.levels.as_ref().unwrap().to_string(), $row.digits.as_ref().unwrap().to_string(), $row.sizes.as_ref().unwrap().to_string(),
                $row.labels.as_ref().unwrap().to_string(), $row.corners.as_ref().unwrap().to_string(), $row.tag.as_ref().unwrap().to_string(),
                $row.pairs.as_ref().unwrap().to_string(), $row.spans.as_ref().unwrap().to_string(), $row.multi.as_ref().unwrap().to_string(),
                $row.names.as_ref().unwrap().to_string(), $row.padded.as_ref().unwrap().to_string(), $row.dates.as_ref().unwrap().to_string(),
                $row.documents.as_ref().unwrap().to_string(), $row.numbers.as_ref().unwrap().to_string(),
            ]
        };
    }
    for (index, (made, back)) in texts!(row).into_iter().zip(texts!(read)).enumerate() {
        let name = columns.split(", ").nth(index).unwrap();
        check(failures, name, (made.as_str(), back.as_str()), (stored.get(index), stored.get(index)));
    }
    insert!(2, read);
    let distinct = format!("SELECT count(DISTINCT ({columns})::text) FROM things");
    check(failures, "the rows", client.query_one(&distinct, &[]).await.unwrap().get::<_, i64>(0), 1);
    // The fields of a composite have the collations of their columns, and the domain its own.
    let pairs = read.pairs.unwrap().to_list();
    check(failures, "a field", &pairs[0].as_ref().unwrap().words().cloned(), &Some(words(&["w"])));
    check(failures, "a domain", **read.tag.as_ref().unwrap() < words(&["y"]), true);
}

// What the server says of the text of an array, and what is said of it here.
async fn refused<T: ParsedElement>(failures: &mut Failures, client: &Client<Db>, settings: &Settings, sql: &str, text: &str) {
    let server = client.query_one(&format!("SELECT $1::text::{sql}[]::text"), &[&text]).await;
    let server = match server {
        Ok(row) => format!("taken {}", row.get::<_, &str>(0)),
        Err(error) => {
            let error = error.as_db_error().unwrap().clone();
            format!("{} {}", error.code().code(), error.message())
        }
    };
    let here = match PgArray::<T, 1>::parse(settings, text) {
        Ok(array) => format!("taken {array}"),
        Err(error) => format!("{} {}", error.code(), error.message()),
    };
    check(failures, &format!("{sql}[] of {text}"), here, server);
}
async fn ordered<T: ParsedElement + OrderedElement>(failures: &mut Failures, client: &Client<Db>, settings: &Settings, sql: &str, texts: &[&str]) {
    let values: Vec<PgArray<T, 1>> = texts.iter().map(|text| PgArray::parse(settings, text).unwrap()).collect();
    for (left, a) in texts.iter().zip(&values) {
        for (right, b) in texts.iter().zip(&values) {
            let query = format!("SELECT btarraycmp($1::text::{sql}[], $2::text::{sql}[])");
            let order: i32 = client.query_one(&query, &[left, right]).await.unwrap().get(0);
            let here = (a.cmp(b) as i32, a == b, a.key() == b.key());
            check(failures, &format!("{sql}[] {left} and {right}"), here, (order.signum(), order == 0, order == 0));
        }
    }
}

async fn elements(failures: &mut Failures, client: &Client<Db>, settings: &Settings) {
    for text in ["{none}", "{low,NULL}", "{\\"a \\\\\\"b\\\\\\"\\"}"] {
        refused::<Level>(failures, client, settings, "level", text).await;
    }
    for text in ["{0}", "{2147483648}", "{1,NULL}", "[0:1]={1,2}"] {
        refused::<Positive>(failures, client, settings, "positive", text).await;
    }
    // The constraints of the domain beneath are checked first.
    for text in ["{0}", "{10}", "{1,NULL}", "{9}"] {
        refused::<Digit>(failures, client, settings, "digit", text).await;
    }
    refused::<Held>(failures, client, settings, "held", "{1,NULL}").await;
    for text in ["{small,NULL}", "{medium}"] {
        refused::<Size>(failures, client, settings, "size", text).await;
    }
    refused::<Little>(failures, client, settings, "little", "{medium}").await;
    refused::<Label>(failures, client, settings, "label", "{a,\\"\\"}").await;
    refused::<Corner>(failures, client, settings, "corner", "{(1,1);NULL}").await;
    refused::<Corner>(failures, client, settings, "corner", "{\\"(1,1),(0,0)\\",\\"(1,1),(0,0)\\"}").await;
    // A NULL a domain holds not is refused of a list too.
    let null = |error: SqlError| (error.code().to_owned(), error.message().to_owned());
    let not_null = |name: &str| ("23502".to_owned(), format!("domain {name} does not allow null values"));
    check(failures, "a NULL digit", PgArray::<Digit, 1>::new(vec![None]).map_err(null).err(), Some(not_null("digit")));
    check(failures, "a NULL held", PgArray::<Held, 1>::new(vec![None]).map_err(null).err(), Some(not_null("held")));
    check(failures, "a NULL positive", PgArray::<Positive, 1>::new(vec![None]).is_ok(), true);
    ordered::<Level>(failures, client, settings, "level", &["{low}", "{high}", "{mid,low}", "{NULL}"]).await;
    ordered::<Positive>(failures, client, settings, "positive", &["{1}", "{2}", "{1,2}", "[0:0]={1}"]).await;
    ordered::<Label>(failures, client, settings, "label", &["{a}", "{B}", "{é}"]).await;
    ordered::<Numeric>(failures, client, settings, "numeric", &["{1.0}", "{1.00}", "{1.0,2}", "{NaN}", "{NULL}", "{}"]).await;
    for text in ["{\\"[2,1)\\"}", "{\\"[1,2\\"}", "{\\"[ 1.50,2)\\",empty,NULL}"] {
        refused::<Span>(failures, client, settings, "span", text).await;
    }
    ordered::<Span>(failures, client, settings, "span", &["{\\"[1.0,2)\\"}", "{\\"[1,2.0)\\"}", "{\\"(1,2)\\"}", "{empty}", "{\\"(,2)\\"}", "{NULL}"]).await;
    ordered::<Int4Multirange>(failures, client, settings, "int4multirange", &["{\\"{[1,2)}\\"}", "{\\"{[1,1]}\\"}", "{\\"{}\\"}", "{\\"{[1,2),[5,6)}\\"}"]).await;
    // A type without a binary form is refused by its name, in an array of any.
    let ty = |sql: &str| format!("SELECT $1::{sql}[]");
    let name = PgArray::<_, 1>::new(vec![Some(Regclass::from_name("grids"))]).unwrap();
    let error = client.query_one(&ty("regclass"), &[&name]).await.unwrap_err();
    check(failures, "an alias by name", format!("{error:?}").contains("regclass"), true);
    let empty = PgArray::<_, 1>::new(vec![Some(Int2vector::parse("").unwrap())]).unwrap();
    let error = client.query_one(&ty("int2vector"), &[&empty]).await.unwrap_err();
    check(failures, "an empty vector", format!("{error:?}").contains("int2vector"), true);
    let grant = PgArray::<_, 1>::new(vec![Some(Aclitem::from_text(settings, "=r/postgres"))]).unwrap();
    let error = client.query_one(&ty("aclitem"), &[&grant]).await.unwrap_err();
    check(failures, "an aclitem", format!("{error:?}").contains("aclitem"), true);
    let document = PgArray::<Json, 1>::parse(settings, "{\\"{\\\\\\"b\\\\\\": 1, \\\\\\"a\\\\\\":  2}\\",NULL}").unwrap();
    let sent: String = client.query_one("SELECT $1::json[]::text", &[&document]).await.unwrap().get(0);
    check(failures, "a json", sent, document.to_string());
}

async fn bounds(failures: &mut Failures, client: &Client<Db>, settings: &Settings) {
    let counts = |lower| Some(PgArray::of(vec![ArrayDimension::new(lower, 1)], some(&[5])).unwrap());
    let words = |list: &[&str]| Some(PgArray::varchar(settings, list.iter().map(|word| Some((*word).to_owned())).collect()).unwrap());
    let mut row = BoundParams { id: 1, counts: counts(0), words: words(&["b"]), level: Some(PgArray::try_from(vec![Positive::new(1).unwrap()]).unwrap()) };
    check(failures, "a bounded row", bound(client, &row).await.is_ok(), true);
    row.id = 2;
    let cases = [
        ("low", BoundParams { counts: counts(1), ..row.clone() }),
        ("short", BoundParams { words: words(&["d"]), ..row.clone() }),
        ("short", BoundParams { words: words(&["a", "b", "c"]), ..row.clone() }),
        ("22001", BoundParams { words: words(&["abcd"]), ..row.clone() }),
    ];
    for (name, params) in cases {
        let here = bound(client, &params).await.unwrap_err();
        let db::pgsid::QueryError::Database(_) = here else {
            // Refused as the server refuses it, before a statement was sent.
            let insert = "INSERT INTO bounded VALUES ($1, $2, $3::text[], $4)";
            let server = client.execute(insert, &[&params.id, &params.counts, &params.words, &params.level]).await.unwrap_err();
            let server = server.as_db_error().unwrap();
            let named = [Some(server.code().code()), server.constraint()].contains(&Some(name));
            check(failures, name, (named, here.to_string().contains(name)), (true, true));
            continue;
        };
        failures.push(format!("{name} was left to the server"));
    }
    // A value a domain refuses is refused before an array holds it, as the server refuses the array.
    let sent = PgArray::<Positive, 1>::try_from(vec![sent_integer(0)]).unwrap();
    let server = client.execute("INSERT INTO bounded (id, level) VALUES (3, $1)", &[&sent]).await.unwrap_err();
    let server = server.as_db_error().map(|error| (error.code().code().to_owned(), error.message().to_owned()));
    let here = Positive::new(0).map_err(|error| (error.code().to_owned(), error.message().to_owned())).err();
    check(failures, "above", here, server);
}

#[tokio::main]
async fn main() {
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let client = Client::connect(client, Settings::default()).await.unwrap();
    let settings = Settings { array_nulls: Some(ArrayNulls::new(true)), ..client.settings().clone() };
    let mut failures = Vec::new();
    grids(&mut failures, &client, &settings).await;
    plots(&mut failures, &client).await;
    things(&mut failures, &client, &settings).await;
    elements(&mut failures, &client, &settings).await;
    bounds(&mut failures, &client, &settings).await;
    if !failures.is_empty() {
        eprintln!("{}", failures.join("\\n"));
        std::process::exit(1);
    }
    println!("ok");
}
`

const cargo = process.env['PGSID_CARGO_BINARY'] ?? 'cargo'
const cargoAvailable = spawnSync(cargo, ['--version'], { encoding: 'utf8' }).status === 0

let root: string
let db: PGlite
let server: Awaited<ReturnType<typeof servePglite>>

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgsid-rust-arrays-'))
  db = await PGlite.create()
  await db.exec(schema)
  server = await servePglite(db)
}, 120_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

it.skipIf(!cargoAvailable)(
  'writes and reads Rust arrays of their declared dimension counts',
  async () => {
    await writeRustCrate(root, 'pgsid-rust-arrays')
    await writeFile(join(root, 'schema.sql'), schema)
    await mkdir(join(root, 'queries'))
    await writeFile(join(root, 'queries/arrays.sql'), queries)
    await writeFile(
      join(root, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  codegen:
    rust:
      schema: { outDir: src/db }
      queries:
        out:
          queries: src/queries
`,
    )
    const built = await buildProject({ baseDirectory: root })
    expect(built.state.diagnostics).toEqual([])
    await writeFile(join(root, 'src', 'main.rs'), main)
    const result = await promisify(execFile)(cargo, ['run', '--offline', '--quiet'], {
      cwd: root,
      env: {
        ...process.env,
        CARGO_TARGET_DIR: join(sharedTempDirectory, 'pgsid-cargo-target'),
        PGSID_RUST_TEST_DATABASE_URL: `postgres://postgres@127.0.0.1:${server.port}/postgres?sslmode=disable`,
      },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((error: { stdout?: string; stderr?: string }) => {
      throw new Error(`Rust run failed:\n${error.stdout}\n${error.stderr}`, { cause: error })
    })
    expect(result.stdout).toContain('ok')
  },
  1_000_000,
)
