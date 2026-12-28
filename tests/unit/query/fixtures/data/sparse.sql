-- Data state: sparse.
--
-- One row in each of the four tables at the top of the FK graph, and nothing
-- below them. Every table that hangs off those four is empty, so a join onto
-- one is unmatched while its driving side still produces a row — the shape that
-- distinguishes "no rows at all" from "a row whose right-hand side is NULL".
--
-- The single customer has a NULL name, so a nullable column is nullable here
-- even at this volume.
--
-- Explicit ids stay below 1000: the identity columns in `schema.sql` start
-- there, so a fixture that inserts without an id never collides with a row
-- written by a data state.

-- Exactly one row in t, u and v. A scalar subquery over a whole table
-- (`(SELECT id FROM t)`) raises on two rows and returns nothing on none, so a
-- one-row table is the only state under which it can be observed at all.
INSERT INTO t (id, name, val, active) VALUES (1, NULL, 'x', true);
INSERT INTO written_coercion (id, state, amount) VALUES (1, 'a', NULL), (2, 'b', 'present');
INSERT INTO written_integer (id, state) VALUES (1, 1);
INSERT INTO written_numeric (id, state, amount) VALUES (1, 9007199254740993, NULL);
-- The one `u` row carries the status the promotion fixtures filter on, so
-- their liveness does not depend on a random draw producing that value.
INSERT INTO u (id, t_id, email, val, status) VALUES (1, 1, 'u1@b.c', NULL, 'active');
INSERT INTO v (id, u_id, amount) VALUES (1, 1, NULL);
-- The conflict seed: an ON CONFLICT (id) statement inserting id 1 takes its
-- DO UPDATE arm here and its plain-insert arm under `empty` — the two paths
-- a conditional rejection site needs both of. NULL name keeps the nullable
-- column witnessable through the conflict path too. `tag` is of a NOT NULL
-- domain, which takes a NULL that is of the domain already.
INSERT INTO ck (id, name, val, tag) VALUES (1, NULL, 'sv', (SELECT tag FROM ck WHERE false));

-- Generated-column rows: one with b NULL (witnesses `label`'s NULL — the
-- strict || propagates it) and one with b present (liveness for fixtures
-- filtering on b). `gm` is deliberately absent from `dense`, so a LEFT
-- JOIN onto it null-extends there — the joinState-gate witness.
INSERT INTO gm (a, b) VALUES (1, NULL);
INSERT INTO gm (a, b) VALUES (2, 'bee');

INSERT INTO categories (id, parent_id, slug, name) VALUES (1, NULL, 'root', 'Root');
INSERT INTO customers (id, email, name) VALUES (1, 'a@b.c', NULL);
INSERT INTO products (id, category_id, sku, name, price) VALUES (1, NULL, 'S1', 'P1', 10);
INSERT INTO orders (id, customer_id, status, placed_at) VALUES (1, 1, 'fulfilled', now());

-- CHECK-conditional rows: one guest per discriminator arm the fixtures filter
-- on. guest 1 shares t's single id (1) with a status OUTSIDE the CHECK's
-- WHEN set, so the LEFT-JOIN-gate fixture's ON equality matches while its
-- status conjunct fails — the null-extension witness. The housed guest's NULL
-- vip_reason witnesses the NOT ENFORCED negative; badge is non-null on every
-- row because NOT VALID still gates new writes.
INSERT INTO guest (id, status, arrived_at, room, note, vip_reason, badge) VALUES
  (1, 'in-flight',   NULL,  NULL,    NULL,           NULL, 'b-1'),
  (2, 'housed',      now(), 'r-201', NULL,           NULL, 'b-2'),
  (3, 'arrived',     now(), NULL,    'early arrival', 'repeat visitor', 'b-3'),
  (4, 'checked-out', NULL,  NULL,    'left on time', NULL, 'b-4');

INSERT INTO written_state (id, state, source_value) VALUES
  (1, 'ready',  'alpha'),
  (2, 'vacant', NULL),
  (3, 'ready',  'beta');

INSERT INTO written_state_hook (id, state, source_value) VALUES
  (1, 'full', 'before-1'),
  (2, 'full', 'before-2');

-- Wave 9 rows: one txn per verdict arm (id 4's NULL fraud_score witnesses
-- the manual-check ambiguity) and one audit_log row per CHECK arm pair.
-- nd gets the ('a', NULL) row a REAL case-insensitive collation would
-- return for WHERE tag = 'A' (the gate's counterexample) plus an ('A', …)
-- row for liveness — under PGlite's bytewise stub only the latter matches,
-- and its CHECK routes it through the second arm, so x must be non-null
-- and the gate fixture records unwitnessability instead. (Under real ICU
-- this second insert would take the FIRST arm and be rejected — data
-- states only ever run in PGlite.)
INSERT INTO txn (id, fraud_score) VALUES (1, 80), (2, 50), (3, 10), (4, NULL);
INSERT INTO audit_log (id, kind, actor, bot_id, n, a, b) VALUES
  (1, 'manual', 'alice', NULL,    1, 'a-one', NULL),
  (2, 'auto',   NULL,    'bot-7', 2, NULL,    'b-two');
INSERT INTO nd (tag, x) VALUES ('a', NULL), ('A', 'ax');

-- Wave 11 rows: one locker per simple-CASE arm — the assigned one carries
-- the combo (and therefore an opened_at, per the implication CHECK), the
-- free one witnesses combo's nullable claim.
INSERT INTO locker (code, combo, opened_at) VALUES
  ('assigned', '13-9', now()),
  ('free',     NULL,   NULL);

-- Wave 11b rows: the full go-chain and an idle row whose NULLs witness
-- every link's nullable claim outside the chain.
INSERT INTO chain3 (stage, a, b, c) VALUES
  ('go',   'ax', 'bx', now()),
  ('idle', NULL, NULL, NULL);

-- The dead-literal rows. Both guarded columns must be filled — PostgreSQL
-- enforces those two constraints, which is the whole claim — while `note`
-- goes NULL on one row, witnessing that its vacuous `true OR …` constraint
-- proves nothing.
INSERT INTO relay (id, route, hop, note) VALUES
  (1, 'r-north', 'h1', 'checked'),
  (2, 'r-south', 'h2', NULL);

-- Wave 11c rows: a stocked and a discontinued item; a team and a solo
-- subscription (the solo one's NULLs witness the unchained claims).
INSERT INTO stock (qty, discontinued_at) VALUES (5, NULL), (0, now());
INSERT INTO subscription (plan, seats, overflow_contact) VALUES
  ('team', 3, 'ops@x.y'),
  ('solo', 1, NULL);

-- fk_chi is an inheritance CHILD of fk_par, which carries a NOT NULL foreign
-- key onto orders — and a parent's FK is not copied to a child (measured), so
-- this row dangles legally. `FROM fk_par` scans the tree and reads it, which
-- is what witnesses the tree gate on foreign-key entailment.
INSERT INTO fk_chi (id, o_id) VALUES (901, 90001);

-- A materialized view holds its own rows: refresh it once the tables it
-- reads are populated, or every claim over it is unwitnessable for a reason
-- that is an artefact of load order.
REFRESH MATERIALIZED VIEW warehouse_totals;
