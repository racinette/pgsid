import { afterAll, beforeAll, expect, it } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../support/declared-settings.js'
import { servePglite } from '../support/pglite-server.js'
import { rustDecoded, writeRustCrate } from '../support/rust-crate.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'

const schema = `CREATE TYPE pay_kind AS ENUM ('paid', 'pending', 'refunded');
CREATE TABLE accounts (id int PRIMARY KEY, name text NOT NULL);
CREATE TABLE payments (id int PRIMARY KEY, account_id int, kind pay_kind NOT NULL, paid_at date,
  CHECK ((kind = 'paid') = (paid_at IS NOT NULL)));
CREATE TABLE notes (id int PRIMARY KEY, payment_id int NOT NULL, body text NOT NULL);
CREATE TABLE contacts (id int PRIMARY KEY, email text, phone text, CHECK (num_nonnulls(email, phone) = 1));
CREATE TABLE levels (id int PRIMARY KEY, level int NOT NULL, reason text,
  CHECK ((level = -1) = (reason IS NOT NULL)));
CREATE TABLE flags (id int PRIMARY KEY, active boolean NOT NULL, since date,
  CHECK ((active AND since IS NOT NULL) OR (NOT active AND since IS NULL)));
CREATE TABLE shipments (id int PRIMARY KEY, account_id int NOT NULL, kind pay_kind NOT NULL, sent_at date,
  paid boolean NOT NULL, receipt text,
  CHECK ((kind = 'paid') = (sent_at IS NOT NULL)),
  CHECK ((paid AND receipt IS NOT NULL) OR (NOT paid AND receipt IS NULL)));
CREATE TABLE wholes (id int PRIMARY KEY, p1 text, p2 text, p3 text, p4 text, p5 text, p6 text, p7 text, p8 text, p9 text, p10 text,
  CHECK (num_nulls(p1, p2, p3, p4, p5, p6, p7, p8, p9, p10) IN (0, 10)));
CREATE TABLE parts (id int PRIMARY KEY, p1 text, p2 text, p3 text, p4 text, p5 text, p6 text, p7 text, p8 text, p9 text, p10 text,
  CHECK (num_nulls(p1, p2, p3, p4, p5, p6, p7, p8, p9, p10) < 10));
CREATE TABLE plans (id int PRIMARY KEY, tier text NOT NULL CHECK (tier IN ('free', 'pro')), price numeric NOT NULL,
  note text, CHECK ((tier = 'pro') = (note IS NOT NULL)));
CREATE TABLE grids (id int PRIMARY KEY, cells int[], wide int[]);
CREATE TABLE spans (id int PRIMARY KEY, low int NOT NULL, high int NOT NULL, label text,
  CONSTRAINT spans_ordered CHECK (low <= high), CONSTRAINT spans_label CHECK (length(label) < 4));
CREATE TABLE products (name text PRIMARY KEY, price numeric NOT NULL CONSTRAINT products_price CHECK (price > 0));
CREATE DOMAIN dpos AS integer CONSTRAINT dpos_positive CHECK (VALUE > 0);
CREATE DOMAIN dnn AS integer NOT NULL;
CREATE TABLE baskets (id int PRIMARY KEY, counts dpos[], marks dnn[],
  total int NOT NULL CONSTRAINT baskets_total CHECK (total >= 0));
`
const seed = `INSERT INTO accounts VALUES (1, 'ann'), (2, 'bob'), (3, 'cat');
INSERT INTO payments VALUES (10, 1, 'paid', '2026-01-02'), (11, 1, 'pending', NULL), (12, 2, 'refunded', NULL);
INSERT INTO notes VALUES (100, 10, 'first'), (101, 11, 'second');
INSERT INTO contacts VALUES (1, 'a@x', NULL), (2, NULL, '555');
INSERT INTO levels VALUES (1, -1, 'banned'), (2, 3, NULL);
INSERT INTO flags VALUES (1, true, '2026-01-01'), (2, false, NULL);
INSERT INTO shipments VALUES (20, 1, 'paid', '2026-02-03', true, 'r-1'), (21, 2, 'pending', NULL, false, NULL);
INSERT INTO wholes VALUES (1, 'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8', 'v9', 'v10');
INSERT INTO wholes (id) VALUES (2);
INSERT INTO parts VALUES (1, 'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8', 'v9', 'v10');
INSERT INTO parts (id, p3, p5) VALUES (2, 'v3', 'v5');
INSERT INTO parts (id, p10) VALUES (3, 'v10');
INSERT INTO products VALUES ('widget', 3), ('é', 4);
INSERT INTO baskets VALUES (1, '{1}', '{1}', 1);
`
const queries = `-- name: ListAccountPayments :many
SELECT a.id, a.name, p.id AS payment_id, p.kind, p.paid_at FROM accounts a LEFT JOIN payments p ON p.account_id = a.id ORDER BY a.id, p.id;
-- name: ListAccountTrails :many
SELECT a.id, p.id AS payment_id, p.kind, n.id AS note_id, n.body FROM accounts a LEFT JOIN payments p ON p.account_id = a.id LEFT JOIN notes n ON n.payment_id = p.id ORDER BY a.id, p.id, n.id;
-- name: ListAccountNotes :many
SELECT a.id, p.id AS payment_id, p.kind, p.paid_at, n.body FROM accounts a LEFT JOIN (payments p JOIN notes n ON n.payment_id = p.id) ON p.account_id = a.id ORDER BY a.id, p.id, n.id;
-- name: ListPayments :many
SELECT id, kind, paid_at FROM payments ORDER BY id;
-- name: GetContact :one
SELECT id, email, phone FROM contacts WHERE id = @id;
-- name: GetLevel :one
SELECT id, level, reason FROM levels WHERE id = @id;
-- name: GetFlag :one
SELECT id, active, since FROM flags WHERE id = @id;
-- name: ListShipments :many
SELECT id, kind, sent_at, paid, receipt FROM shipments ORDER BY id;
-- name: ListAccountShipments :many
SELECT a.id, s.id AS shipment_id, s.kind, s.sent_at, s.paid, s.receipt FROM accounts a LEFT JOIN shipments s ON s.account_id = a.id ORDER BY a.id;
-- name: ListWholes :many
SELECT * FROM wholes ORDER BY id;
-- name: ListParts :many
SELECT * FROM parts ORDER BY id;
-- name: AddPlan :exec
INSERT INTO plans (id, tier, price, note) VALUES (@id, @tier, @price, @note);
-- name: ListPlans :many
SELECT id, tier, price FROM plans ORDER BY id;
-- name: RaisePrices :execrows
UPDATE plans SET price = price * @factor WHERE tier = @tier;
-- name: AddGrid :exec
INSERT INTO grids (id, cells, wide) VALUES (@id, @cells, @wide);
-- name: GetGrid :one
SELECT cells, wide FROM grids WHERE id = @id;
-- name: AddSpan :exec
INSERT INTO spans (id, low, high, label) VALUES (@id, @low, @high, @label);
-- name: MoveSpans :execrows
UPDATE spans SET low = @low, high = @high, label = @label WHERE id = @id;
-- name: AddSpanReturning :one
INSERT INTO spans (id, low, high, label) VALUES (@id, @low, @high, @label) RETURNING id, low, high;
-- name: ShiftSpans :execrows
UPDATE spans SET low = @low, high = @high WHERE id = @id;
-- name: MoveSpansReturning :many
UPDATE spans SET low = @low, high = @high, label = @label WHERE id = @id RETURNING id, low, high;
-- name: SetPrice :execrows
UPDATE products SET price = @price WHERE name = @name;
-- name: SetPriceAt :execrows
UPDATE products SET price = $1 WHERE name = $2;
-- name: FillBasket :execrows
UPDATE baskets SET counts = @counts, total = @total WHERE id = @id;
`

// The generated query functions against the server through tokio-postgres: each group of a row
// is one field holding the variant its columns say the row is, carrying only the columns its rows
// can hold; parameters and rows keep the types the schema's values have.
const main = `mod db;
mod queries {
    pub mod groups;
}

use db::pgsid::{Array1Or2, CheckError, CheckValue, Date, Numeric, QueryError};
use db::public::{BasketsCheckInput, Dnn, Dpos, PayKind};
use queries::groups::*;

${rustDecoded}
fn day(year: i32, month: i32, date: i32) -> Date {
    Date::new(year, month, date).unwrap()
}

// The constraint a statement left unsent fails, as the server's message names it.
fn rejection<T>(result: Result<T, QueryError>) -> Option<String> {
    match result {
        Err(QueryError::Check(error)) => Some(error.to_string()),
        _ => None,
    }
}

macro_rules! check {
    ($failures:ident, $got:expr, $want:expr) => {
        let got = $got;
        let want = $want;
        if got != want {
            eprintln!("{}: {:?}, want {:?}", stringify!($got), got, want);
            $failures += 1;
        }
    };
}

#[tokio::main]
async fn main() {
    let url = std::env::var("PGSID_RUST_TEST_DATABASE_URL").unwrap();
    let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let client = db::pgsid::Client::connect(client, pgsid::Settings::default()).await.unwrap();
    let mut failures = 0;

    let rows = list_account_payments(&client).await.unwrap();
    check!(failures, rows.iter().map(|row| row.p.clone()).collect::<Vec<_>>(), vec![
        ListAccountPaymentsP::Paid { payment_id: 10, paid_at: day(2026, 1, 2) },
        ListAccountPaymentsP::Other { payment_id: 11, kind: PayKind::Pending },
        ListAccountPaymentsP::Other { payment_id: 12, kind: PayKind::Refunded },
        ListAccountPaymentsP::Absent,
    ]);
    check!(failures, (rows[3].id, rows[3].name.as_str()), (3, "cat"));

    // Independent outer joins are groups of their own.
    let rows = list_account_trails(&client).await.unwrap();
    check!(failures, rows.iter().map(|row| (row.p.clone(), row.n.clone())).collect::<Vec<_>>(), vec![
        (ListAccountTrailsP::Present { payment_id: 10, kind: PayKind::Paid }, ListAccountTrailsN::Present { note_id: 100, body: "first".to_owned() }),
        (ListAccountTrailsP::Present { payment_id: 11, kind: PayKind::Pending }, ListAccountTrailsN::Present { note_id: 101, body: "second".to_owned() }),
        (ListAccountTrailsP::Present { payment_id: 12, kind: PayKind::Refunded }, ListAccountTrailsN::Absent),
        (ListAccountTrailsP::Absent, ListAccountTrailsN::Absent),
    ]);

    // A joined side that is itself a join is one group holding both relations' columns.
    let rows = list_account_notes(&client).await.unwrap();
    check!(failures, rows.iter().map(|row| row.p.clone()).collect::<Vec<_>>(), vec![
        ListAccountNotesP::Paid { payment_id: 10, paid_at: day(2026, 1, 2), body: "first".to_owned() },
        ListAccountNotesP::Other { payment_id: 11, kind: PayKind::Pending, body: "second".to_owned() },
        ListAccountNotesP::Absent,
        ListAccountNotesP::Absent,
    ]);

    let payments = list_payments(&client).await.unwrap();
    check!(failures, payments.iter().map(|row| row.payments.clone()).collect::<Vec<_>>(), vec![
        ListPaymentsPayments::Paid { paid_at: day(2026, 1, 2) },
        ListPaymentsPayments::Other { kind: PayKind::Pending },
        ListPaymentsPayments::Other { kind: PayKind::Refunded },
    ]);
    let contact = |id| GetContactParams { id: Some(id) };
    check!(failures, get_contact(&client, &contact(1)).await.unwrap().map(|row| row.contacts), Some(GetContactContacts::Email { email: "a@x".to_owned() }));
    check!(failures, get_contact(&client, &contact(2)).await.unwrap().map(|row| row.contacts), Some(GetContactContacts::Phone { phone: "555".to_owned() }));
    check!(failures, get_contact(&client, &contact(9)).await.unwrap(), None);
    let level = |id| GetLevelParams { id: Some(id) };
    check!(failures, get_level(&client, &level(1)).await.unwrap().map(|row| row.levels), Some(GetLevelLevels::LevelMinus1 { reason: "banned".to_owned() }));
    check!(failures, get_level(&client, &level(2)).await.unwrap().map(|row| row.levels), Some(GetLevelLevels::Other { level: 3 }));
    let flag = |id| GetFlagParams { id: Some(id) };
    check!(failures, get_flag(&client, &flag(1)).await.unwrap().map(|row| row.flags), Some(GetFlagFlags::ActiveTrue { since: day(2026, 1, 1) }));
    check!(failures, get_flag(&client, &flag(2)).await.unwrap().map(|row| row.flags), Some(GetFlagFlags::ActiveFalse));

    // Ten columns that are NULL together are two variants; ten of which one is set are ten, each
    // of the first one set and the later ones either way.
    let v = |index: i32| format!("v{index}");
    check!(failures, list_wholes(&client).await.unwrap().into_iter().map(|row| row.wholes).collect::<Vec<_>>(), vec![
        ListWholesWholes::P1P2P3P4P5P6P7P8P9P10 { p1: v(1), p2: v(2), p3: v(3), p4: v(4), p5: v(5), p6: v(6), p7: v(7), p8: v(8), p9: v(9), p10: v(10) },
        ListWholesWholes::None,
    ]);
    check!(failures, list_parts(&client).await.unwrap().into_iter().map(|row| row.parts).collect::<Vec<_>>(), vec![
        ListPartsParts::P1 { p1: v(1), p2: Some(v(2)), p3: Some(v(3)), p4: Some(v(4)), p5: Some(v(5)), p6: Some(v(6)), p7: Some(v(7)), p8: Some(v(8)), p9: Some(v(9)), p10: Some(v(10)) },
        ListPartsParts::P3 { p3: v(3), p4: None, p5: Some(v(5)), p6: None, p7: None, p8: None, p9: None, p10: None },
        ListPartsParts::P10 { p10: v(10) },
    ]);

    // Two case groups of one table are named by their discriminants; under an outer join the
    // present variant holds both.
    let shipments = list_shipments(&client).await.unwrap();
    check!(failures, shipments.iter().map(|row| (row.kind.clone(), row.paid.clone())).collect::<Vec<_>>(), vec![
        (ListShipmentsKind::Paid { sent_at: day(2026, 2, 3) }, ListShipmentsPaid::PaidTrue { receipt: "r-1".to_owned() }),
        (ListShipmentsKind::Other { kind: PayKind::Pending }, ListShipmentsPaid::PaidFalse),
    ]);
    let rows = list_account_shipments(&client).await.unwrap();
    check!(failures, rows.iter().map(|row| row.s.clone()).collect::<Vec<_>>(), vec![
        ListAccountShipmentsS::Present {
            shipment_id: 20,
            kind: ListAccountShipmentsSPresentKind::Paid { sent_at: day(2026, 2, 3) },
            paid: ListAccountShipmentsSPresentPaid::PaidTrue { receipt: "r-1".to_owned() },
        },
        ListAccountShipmentsS::Present {
            shipment_id: 21,
            kind: ListAccountShipmentsSPresentKind::Other { kind: PayKind::Pending },
            paid: ListAccountShipmentsSPresentPaid::PaidFalse,
        },
        ListAccountShipmentsS::Absent,
    ]);

    // Writes and counts, and a column whose CHECKs admit only some literals read as their enum.
    let price = |text: &str| Numeric::parse(text).unwrap();
    add_plan(&client, &AddPlanParams { id: 1, tier: db::public::PlansTier::Free, price: price("0"), note: None }).await.unwrap();
    add_plan(&client, &AddPlanParams { id: 2, tier: db::public::PlansTier::Pro, price: price("9.50"), note: Some("support".to_owned()) }).await.unwrap();
    let raised = raise_prices(&client, &RaisePricesParams { factor: price("2"), tier: Some("pro".to_owned()) }).await.unwrap();
    check!(failures, raised, 1);
    let plans = list_plans(&client).await.unwrap();
    check!(failures, plans.iter().map(|row| (row.id, row.tier, row.price.to_string())).collect::<Vec<_>>(), vec![
        (1, db::public::PlansTier::Free, "0".to_owned()),
        (2, db::public::PlansTier::Pro, "19.00".to_owned()),
    ]);

    // Arrays take the dimension counts their columns declare.
    add_grid(&client, &AddGridParams { id: 1, cells: Some(Array1Or2::D2(::pgsid::PgArray::new(vec![vec![Some(1), Some(2)], vec![Some(3), None]]).unwrap())), wide: Some(::pgsid::PgArray::new(vec![vec![Some(4)]]).unwrap()) }).await.unwrap();
    check!(failures, get_grid(&client, &GetGridParams { id: Some(1) }).await.unwrap(), Some(GetGridRow {
        cells: Some(Array1Or2::D2(::pgsid::PgArray::new(vec![vec![Some(1), Some(2)], vec![Some(3), None]]).unwrap())),
        wide: Some(::pgsid::PgArray::new(vec![vec![Some(4)]]).unwrap()),
    }));

    // Every command checks the rows it writes before it sends the statement: a row the CHECKs
    // refuse is refused unsent with the server's error, and one they pass is sent. Text beyond ASCII
    // reads as the server encoding decides, which the connection asked the server for.
    let ordered = Some("new row for relation \\"spans\\" violates check constraint \\"spans_ordered\\"".to_owned());
    let label = |text: &str| Some(text.to_owned());
    check!(failures, rejection(add_span(&client, &AddSpanParams { id: 1, low: 5, high: 1, label: label("a") }).await), ordered.clone());
    check!(failures, rejection(move_spans(&client, &MoveSpansParams { low: 5, high: 1, label: label("a"), id: Some(1) }).await), ordered.clone());
    check!(failures, rejection(add_span_returning(&client, &AddSpanReturningParams { id: 1, low: 5, high: 1, label: label("a") }).await), ordered.clone());
    check!(failures, rejection(move_spans_returning(&client, &MoveSpansReturningParams { low: 5, high: 1, label: label("a"), id: Some(1) }).await), ordered.clone());
    // An UPDATE keeping the label leaves its validated check passed, which the server meets first.
    check!(failures, rejection(shift_spans(&client, &ShiftSpansParams { low: 5, high: 1, id: Some(1) }).await), ordered.clone());
    add_span(&client, &AddSpanParams { id: 1, low: 1, high: 5, label: label("a") }).await.unwrap();
    check!(failures, shift_spans(&client, &ShiftSpansParams { low: 1, high: 6, id: Some(1) }).await.unwrap(), 1);
    check!(failures, move_spans(&client, &MoveSpansParams { low: 2, high: 6, label: label("b"), id: Some(1) }).await.unwrap(), 1);
    check!(failures, add_span_returning(&client, &AddSpanReturningParams { id: 2, low: 3, high: 3, label: None }).await.unwrap(), Some(AddSpanReturningRow { id: 2, low: 3, high: 3 }));
    check!(failures, move_spans_returning(&client, &MoveSpansReturningParams { low: 0, high: 9, label: None, id: Some(2) }).await.unwrap(), vec![MoveSpansReturningRow { id: 2, low: 0, high: 9 }]);
    let long = Some("new row for relation \\"spans\\" violates check constraint \\"spans_label\\"".to_owned());
    check!(failures, rejection(add_span(&client, &AddSpanParams { id: 3, low: 1, high: 2, label: label("éééé") }).await), long.clone());
    check!(failures, rejection(move_spans(&client, &MoveSpansParams { low: 1, high: 2, label: label("éééé"), id: Some(1) }).await), long.clone());
    check!(failures, rejection(add_span_returning(&client, &AddSpanReturningParams { id: 3, low: 1, high: 2, label: label("éééé") }).await), long.clone());
    check!(failures, rejection(move_spans_returning(&client, &MoveSpansReturningParams { low: 1, high: 2, label: label("éééé"), id: Some(1) }).await), long.clone());

    // The server reads every parameter by its type before it checks a row, a WHERE parameter's
    // too: a price the CHECK refuses is refused unsent once the name is read, a name the server
    // cannot read is refused first, and a name whose reading the server encoding leaves undecided
    // is skipped so a definite CHECK violation still rejects unsent.
    async fn server(client: &mut tokio_postgres::Client, price: &Numeric, name: &str) -> String {
        let db = client.transaction().await.unwrap();
        let message = match db.execute(SET_PRICE_SQL, &[price, &name]).await {
            Ok(_) => "accepted".to_owned(),
            Err(error) => error.as_db_error().map_or_else(|| error.to_string(), |db| db.message().to_owned()),
        };
        db.rollback().await.unwrap();
        message
    }
    let mut client = client;
    let refused = set_price(&client, &SetPriceParams { price: price("-1"), name: Some("widget".to_owned()) }).await;
    check!(failures, rejection(refused), Some(server(client.get_mut(), &price("-1"), "widget").await));
    let unread = set_price(&client, &SetPriceParams { price: price("-1"), name: Some("a\0b".to_owned()) }).await;
    check!(
        failures,
        match unread {
            Err(QueryError::Parameter { parameter, error }) => Some((parameter, error.code().to_owned(), error.message().to_owned())),
            _ => None,
        },
        Some(("name", "22021".to_owned(), server(client.get_mut(), &price("-1"), "a\0b").await))
    );
    let skipped = set_price(&client, &SetPriceParams { price: price("-1"), name: Some("é".to_owned()) }).await;
    check!(failures, rejection(skipped), Some(server(client.get_mut(), &price("-1"), "é").await));
    check!(failures, set_price(&client, &SetPriceParams { price: price("5"), name: Some("é".to_owned()) }).await.unwrap(), 1);
    check!(failures, set_price(&client, &SetPriceParams { price: price("5"), name: Some("widget".to_owned()) }).await.unwrap(), 1);
    // A positional parameter is named as the server names it.
    check!(
        failures,
        match set_price_at(&client, &SetPriceAtParams { param_1: price("-1"), param_2: Some("a\0b".to_owned()) }).await {
            Err(QueryError::Parameter { parameter, .. }) => Some(parameter),
            _ => None,
        },
        Some("$2")
    );
    // A value the domain refuses is refused as it is made, before an array holds it, with the error the
    // server gives for an array of one.
    let db = client.transaction().await.unwrap();
    let counts = Some(::pgsid::PgArray::new(vec![Some(Dpos::new(2).unwrap()), Some(sent_integer(-1))]).unwrap());
    let refused = match db.execute(FILL_BASKET_SQL, &[&counts, &5i32, &Some(1i32)]).await {
        Ok(_) => "accepted".to_owned(),
        Err(error) => error.as_db_error().map_or_else(|| error.to_string(), |db| db.message().to_owned()),
    };
    db.rollback().await.unwrap();
    check!(failures, Dpos::new(-1).unwrap_err().message().to_owned(), refused.clone());
    // One that is there all the same is not checked again: the row's own checks decide, or the server.
    check!(
        failures,
        rejection(fill_basket(&client, &FillBasketParams { counts: counts.clone(), total: -1, id: Some(1) }).await).is_some(),
        true
    );
    let db = client.transaction().await.unwrap();
    check!(
        failures,
        match fill_basket(&db, &FillBasketParams { counts: counts.clone(), total: 5, id: Some(1) }).await {
            Err(QueryError::Database(error)) => error.as_db_error().map(|error| error.message().to_owned()),
            other => Some(format!("{other:?}")),
        },
        Some(refused)
    );
    db.rollback().await.unwrap();
    let basket = BasketsCheckInput { counts: CheckValue::Value(counts.unwrap()), total: CheckValue::Value(-1), ..Default::default() };
    check!(failures, matches!(basket.validate(), Err(CheckError::Violation { .. })), true);
    let db = client.transaction().await.unwrap();
    // A NULL its element's domain refuses is refused as the array is made.
    let marks: Vec<Option<Dnn>> = vec![None];
    let refused = match db.execute("UPDATE baskets SET marks = $1 WHERE id = 1", &[&marks]).await {
        Ok(_) => "accepted".to_owned(),
        Err(error) => error.as_db_error().map_or_else(|| error.to_string(), |db| db.message().to_owned()),
    };
    db.rollback().await.unwrap();
    check!(
        failures,
        ::pgsid::PgArray::<Dnn, 1>::new(marks).err().map(|error| error.message().to_owned()),
        Some(refused)
    );

    if failures > 0 {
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
  root = await mkdtemp(join(tmpdir(), 'pgsid-rust-queries-'))
  db = await PGlite.create()
  await db.exec(schema + seed)
  server = await servePglite(db)
}, 120_000)

afterAll(async () => {
  await server?.close()
  await db?.close()
  await rm(root, { recursive: true, force: true })
})

it.skipIf(!cargoAvailable)(
  'runs generated queries through tokio-postgres and reads each row group as its variant',
  async () => {
    await writeRustCrate(root, 'pgsid-rust-queries')
    await mkdir(join(root, 'queries'))
    await writeFile(join(root, 'schema.sql'), schema)
    await writeFile(join(root, 'queries/groups.sql'), queries)
    await writeFile(
      join(root, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    rust:
      schema: { outDir: src/db }
      queries:
        out:
          queries: src/queries
      mappings:
        column:
          public.grids.cells: { dimensions: [1, 2] }
          public.grids.wide: { dimensions: 2 }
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
