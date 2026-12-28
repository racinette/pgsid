CREATE TYPE order_status AS ENUM ('draft', 'placed', 'paid', 'shipped', 'cancelled');
CREATE TYPE job_state AS ENUM ('queued', 'running', 'done', 'failed');
CREATE DOMAIN email AS text CHECK (VALUE LIKE '%@%');

CREATE TABLE customers (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email email NOT NULL UNIQUE,
  name text,
  tier text NOT NULL DEFAULT 'basic',
  credit numeric(10, 2) NOT NULL DEFAULT 0,
  deleted_at timestamptz
);
CREATE TABLE products (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sku text NOT NULL UNIQUE,
  price numeric(10, 2) NOT NULL,
  stock integer NOT NULL DEFAULT 0,
  attributes jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE orders (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id bigint NOT NULL REFERENCES customers (id),
  status order_status NOT NULL DEFAULT 'draft',
  note text,
  placed_at timestamptz,
  total numeric(12, 2) NOT NULL DEFAULT 0
);
CREATE TABLE order_items (
  order_id bigint NOT NULL REFERENCES orders (id),
  product_id bigint NOT NULL REFERENCES products (id),
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(10, 2) NOT NULL,
  PRIMARY KEY (order_id, product_id)
);
CREATE TABLE jobs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  queue text NOT NULL,
  payload jsonb,
  state job_state NOT NULL DEFAULT 'queued',
  attempts integer NOT NULL DEFAULT 0,
  worker text,
  last_error text
);
CREATE TABLE settings (key text PRIMARY KEY, value text);
CREATE TABLE audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  message text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);

-- Upserts and find-or-create

CREATE FUNCTION upsert_customer(p_email text, p_name text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
  v_id bigint;
BEGIN
  INSERT INTO customers (email, name) VALUES (p_email, p_name)
  ON CONFLICT (email) DO UPDATE SET name = COALESCE(EXCLUDED.name, customers.name)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

CREATE FUNCTION find_or_create_customer(p_email text) RETURNS customers LANGUAGE plpgsql AS $$
DECLARE
  v_customer customers;
BEGIN
  SELECT * INTO v_customer FROM customers WHERE email = p_email;
  IF NOT FOUND THEN
    INSERT INTO customers (email) VALUES (p_email) RETURNING * INTO v_customer;
  END IF;
  RETURN v_customer;
END;
$$;

CREATE FUNCTION ensure_product(p_sku text, p_price numeric, OUT product_id bigint, OUT created boolean)
LANGUAGE plpgsql AS $$
BEGIN
  created := false;
  SELECT id INTO product_id FROM products WHERE sku = p_sku;
  IF product_id IS NULL THEN
    INSERT INTO products (sku, price) VALUES (p_sku, p_price) RETURNING id INTO product_id;
    created := true;
  END IF;
END;
$$;

CREATE FUNCTION insert_ignore_customer(p_email text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
  v_id bigint;
BEGIN
  INSERT INTO customers (email) VALUES (p_email) ON CONFLICT DO NOTHING RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

CREATE FUNCTION set_setting(p_key text, p_value text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_old text;
BEGIN
  SELECT value INTO v_old FROM settings WHERE key = p_key FOR UPDATE;
  IF FOUND THEN
    UPDATE settings SET value = p_value WHERE key = p_key;
  ELSE
    INSERT INTO settings (key, value) VALUES (p_key, p_value);
  END IF;
  RETURN v_old;
END;
$$;

-- Lookups with a fallback

CREATE FUNCTION get_setting(p_key text, p_default text DEFAULT NULL) RETURNS text
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_value text;
BEGIN
  SELECT value INTO v_value FROM settings WHERE key = p_key;
  RETURN COALESCE(v_value, p_default);
END;
$$;

CREATE FUNCTION get_setting_int(p_key text) RETURNS integer LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_value text;
BEGIN
  SELECT value INTO v_value FROM settings WHERE key = p_key;
  IF NOT FOUND OR v_value IS NULL THEN
    RETURN 0;
  END IF;
  RETURN v_value::integer;
EXCEPTION
  WHEN invalid_text_representation THEN
    RETURN -1;
END;
$$;

CREATE FUNCTION customer_name(p_id bigint) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_customer customers%ROWTYPE;
BEGIN
  SELECT * INTO v_customer FROM customers WHERE id = p_id;
  IF NOT FOUND THEN
    RETURN 'unknown';
  ELSIF v_customer.name IS NOT NULL THEN
    RETURN v_customer.name;
  END IF;
  RETURN split_part(v_customer.email, '@', 1);
END;
$$;

CREATE FUNCTION require_customer(p_id bigint) RETURNS customers LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_customer customers;
BEGIN
  SELECT * INTO STRICT v_customer FROM customers WHERE id = p_id;
  RETURN v_customer;
EXCEPTION
  WHEN no_data_found THEN
    RAISE EXCEPTION 'customer % not found', p_id USING ERRCODE = 'P0002';
END;
$$;

CREATE FUNCTION price_of(p_sku text) RETURNS numeric LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_price products.price%TYPE;
BEGIN
  SELECT price INTO v_price FROM products WHERE sku = p_sku;
  IF v_price IS NULL THEN
    RAISE NOTICE 'no product %', p_sku;
    RETURN NULL;
  END IF;
  RETURN v_price;
END;
$$;

CREATE FUNCTION discount_for(p_tier text) RETURNS numeric LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  CASE p_tier
    WHEN 'gold' THEN RETURN 0.20;
    WHEN 'silver' THEN RETURN 0.10;
    ELSE RETURN 0;
  END CASE;
END;
$$;

CREATE FUNCTION tier_label(p_credit numeric) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF p_credit IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN CASE WHEN p_credit >= 1000 THEN 'gold' WHEN p_credit >= 100 THEN 'silver' ELSE 'basic' END;
END;
$$;

CREATE FUNCTION normalize_email(p_email text) RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT AS $$
BEGIN
  RETURN lower(trim(p_email));
END;
$$;

CREATE FUNCTION full_label(p_name text, p_suffix text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  v_label text := trim(p_name);
BEGIN
  IF p_suffix IS NOT NULL THEN
    v_label := v_label || ' ' || p_suffix;
  END IF;
  RETURN v_label;
END;
$$;

-- Status and message

CREATE FUNCTION place_order(p_order_id bigint, OUT status text, OUT error text)
LANGUAGE plpgsql AS $$
DECLARE
  v_order orders;
  v_items integer;
BEGIN
  SELECT * INTO v_order FROM orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    status := 'failed';
    error := 'order not found';
    RETURN;
  END IF;
  IF v_order.status <> 'draft' THEN
    status := 'failed';
    error := format('order is %s', v_order.status);
    RETURN;
  END IF;
  SELECT count(*) INTO v_items FROM order_items WHERE order_id = p_order_id;
  IF v_items = 0 THEN
    status := 'failed';
    error := 'order is empty';
    RETURN;
  END IF;
  UPDATE orders SET status = 'placed', placed_at = now() WHERE id = p_order_id;
  status := 'ok';
END;
$$;

CREATE FUNCTION advance_order(p_order_id bigint) RETURNS order_status LANGUAGE plpgsql AS $$
DECLARE
  v_status order_status;
  v_next order_status;
BEGIN
  SELECT status INTO v_status FROM orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'order % does not exist', p_order_id;
  END IF;
  v_next := CASE v_status
    WHEN 'draft' THEN 'placed'
    WHEN 'placed' THEN 'paid'
    WHEN 'paid' THEN 'shipped'
    ELSE v_status
  END;
  UPDATE orders SET status = v_next WHERE id = p_order_id;
  RETURN v_next;
END;
$$;

CREATE FUNCTION transition(p_from order_status, p_to order_status)
RETURNS TABLE (allowed boolean, reason text) LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF p_from = p_to THEN
    RETURN QUERY SELECT false, 'no change'::text;
  ELSIF p_from = 'cancelled' OR p_from = 'shipped' THEN
    RETURN QUERY SELECT false, 'order is closed'::text;
  ELSE
    RETURN QUERY SELECT true, NULL::text;
  END IF;
END;
$$;

CREATE FUNCTION charge(p_customer_id bigint, p_amount numeric)
RETURNS TABLE (ok boolean, balance numeric, failure text) LANGUAGE plpgsql AS $$
DECLARE
  v_credit numeric;
BEGIN
  SELECT credit INTO v_credit FROM customers WHERE id = p_customer_id FOR UPDATE;
  IF v_credit IS NULL THEN
    ok := false;
    failure := 'no such customer';
    RETURN NEXT;
    RETURN;
  END IF;
  IF v_credit < p_amount THEN
    ok := false;
    balance := v_credit;
    failure := 'insufficient credit';
    RETURN NEXT;
    RETURN;
  END IF;
  UPDATE customers SET credit = credit - COALESCE(p_amount, 0) WHERE id = p_customer_id
  RETURNING credit INTO balance;
  ok := true;
  RETURN NEXT;
END;
$$;

CREATE FUNCTION try_parse_int(p_text text, OUT value integer, OUT error text)
LANGUAGE plpgsql AS $$
BEGIN
  value := p_text::integer;
EXCEPTION
  WHEN OTHERS THEN
    error := SQLERRM;
END;
$$;

CREATE FUNCTION safe_divide(p_a numeric, p_b numeric) RETURNS numeric LANGUAGE plpgsql AS $$
BEGIN
  RETURN p_a / p_b;
EXCEPTION
  WHEN division_by_zero THEN
    RETURN NULL;
END;
$$;

CREATE FUNCTION import_customer(p_email text)
RETURNS TABLE (id bigint, outcome text, detail text) LANGUAGE plpgsql AS $$
#variable_conflict use_column
DECLARE
  v_id bigint;
  v_message text;
  v_detail text;
BEGIN
  INSERT INTO customers (email) VALUES (p_email) RETURNING customers.id INTO v_id;
  RETURN QUERY SELECT v_id, 'inserted'::text, NULL::text;
EXCEPTION
  WHEN unique_violation THEN
    RETURN QUERY SELECT c.id, 'exists'::text, NULL::text FROM customers c WHERE c.email = p_email;
  WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_message = MESSAGE_TEXT, v_detail = PG_EXCEPTION_DETAIL;
    RETURN QUERY SELECT NULL::bigint, 'error'::text, v_message || v_detail;
END;
$$;

-- Queues

CREATE FUNCTION claim_job(p_queue text, p_worker text) RETURNS SETOF jobs LANGUAGE plpgsql AS $$
DECLARE
  v_job jobs;
BEGIN
  SELECT * INTO v_job FROM jobs j WHERE j.queue = p_queue AND j.state = 'queued'
  ORDER BY j.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE jobs SET state = 'running', worker = p_worker, attempts = attempts + 1
  WHERE jobs.id = v_job.id RETURNING * INTO v_job;
  RETURN NEXT v_job;
END;
$$;

CREATE FUNCTION claim_jobs(p_queue text, p_worker text, p_limit integer)
RETURNS TABLE (job_id bigint, job_payload jsonb, job_attempts integer) LANGUAGE plpgsql AS $$
BEGIN
  RETURN QUERY
  UPDATE jobs SET state = 'running', worker = p_worker, attempts = jobs.attempts + 1
  WHERE jobs.id IN (
    SELECT j.id FROM jobs j WHERE j.queue = p_queue AND j.state = 'queued'
    ORDER BY j.id LIMIT p_limit FOR UPDATE SKIP LOCKED
  )
  RETURNING jobs.id, jobs.payload, jobs.attempts;
END;
$$;

CREATE FUNCTION finish_job(p_id bigint, p_error text DEFAULT NULL) RETURNS job_state
LANGUAGE plpgsql AS $$
DECLARE
  v_state job_state;
BEGIN
  UPDATE jobs
  SET state = CASE WHEN p_error IS NULL THEN 'done' ELSE 'failed' END::job_state,
      last_error = p_error
  WHERE id = p_id AND state = 'running'
  RETURNING state INTO v_state;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN v_state;
END;
$$;

CREATE FUNCTION retry_jobs(p_queue text, p_maximum integer) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  v_job record;
  v_count integer := 0;
BEGIN
  FOR v_job IN SELECT id, attempts FROM jobs WHERE queue = p_queue AND state = 'failed' LOOP
    CONTINUE WHEN v_job.attempts >= p_maximum;
    UPDATE jobs SET state = 'queued' WHERE id = v_job.id;
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;

CREATE FUNCTION purge_jobs() RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  v_deleted integer;
  v_total integer := 0;
BEGIN
  LOOP
    DELETE FROM jobs WHERE id IN (SELECT id FROM jobs WHERE state = 'done' LIMIT 1);
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    EXIT WHEN v_deleted = 0;
    v_total := v_total + v_deleted;
  END LOOP;
  RETURN v_total;
END;
$$;

CREATE FUNCTION enqueue(p_queue text, p_payload jsonb DEFAULT '{}') RETURNS jobs LANGUAGE plpgsql AS $$
DECLARE
  v_job jobs;
BEGIN
  INSERT INTO jobs (queue, payload) VALUES (COALESCE(p_queue, 'default'), p_payload)
  RETURNING * INTO v_job;
  RETURN v_job;
END;
$$;

CREATE FUNCTION peek(p_queue text, OUT id bigint, OUT payload jsonb) LANGUAGE plpgsql AS $$
BEGIN
  SELECT j.id, j.payload INTO peek.id, peek.payload FROM jobs j
  WHERE j.queue = p_queue AND j.state = 'queued' ORDER BY j.id LIMIT 1;
END;
$$;

-- Reports

CREATE FUNCTION customer_report() RETURNS TABLE (
  customer_id bigint, customer_email text, order_count bigint, spent numeric, last_order timestamptz
) LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN QUERY
  SELECT c.id, c.email::text, count(o.id), COALESCE(sum(o.total), 0), max(o.placed_at)
  FROM customers c LEFT JOIN orders o ON o.customer_id = c.id
  GROUP BY c.id, c.email;
END;
$$;

CREATE FUNCTION order_lines(p_order_id bigint) RETURNS TABLE (
  sku text, quantity integer, line_total numeric
) LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_line record;
BEGIN
  FOR v_line IN
    SELECT p.sku, i.quantity, i.quantity * i.unit_price AS amount
    FROM order_items i JOIN products p ON p.id = i.product_id
    WHERE i.order_id = p_order_id
  LOOP
    sku := v_line.sku;
    quantity := v_line.quantity;
    line_total := round(v_line.amount, 2);
    RETURN NEXT;
  END LOOP;
END;
$$;

CREATE FUNCTION orders_with_customer() RETURNS TABLE (
  order_id bigint, customer_id bigint, customer_name text
) LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN QUERY
  SELECT o.id, c.id, c.name FROM orders o
  LEFT JOIN customers c ON c.id = o.customer_id AND c.deleted_at IS NULL;
END;
$$;

CREATE FUNCTION stock_summary() RETURNS TABLE (level text, products integer) LANGUAGE plpgsql AS $$
DECLARE
  v_empty integer := 0;
  v_low integer := 0;
  v_product products%ROWTYPE;
BEGIN
  FOR v_product IN SELECT * FROM products LOOP
    IF v_product.stock = 0 THEN
      v_empty := v_empty + 1;
    ELSIF v_product.stock < 5 THEN
      v_low := v_low + 1;
    END IF;
  END LOOP;
  RETURN QUERY VALUES ('empty', v_empty), ('low', v_low);
END;
$$;

CREATE FUNCTION daily_counts(p_days integer) RETURNS TABLE (day date, orders bigint)
LANGUAGE plpgsql STABLE AS $$
BEGIN
  FOR i IN 0..p_days - 1 LOOP
    day := current_date - i;
    SELECT count(*) INTO orders FROM orders o WHERE o.placed_at::date = day;
    RETURN NEXT;
  END LOOP;
END;
$$;

CREATE FUNCTION totals(OUT customers bigint, OUT revenue numeric, OUT average numeric)
LANGUAGE plpgsql STABLE AS $$
BEGIN
  SELECT count(*) INTO customers FROM customers;
  SELECT COALESCE(sum(total), 0), avg(total) INTO revenue, average FROM orders WHERE status <> 'draft';
END;
$$;

CREATE FUNCTION search_customers(p_term text) RETURNS SETOF customers LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF p_term IS NULL OR p_term = '' THEN
    RETURN QUERY SELECT * FROM customers;
  ELSE
    RETURN QUERY SELECT * FROM customers WHERE email LIKE '%' || p_term || '%';
  END IF;
END;
$$;

CREATE FUNCTION search_dynamic(p_column text, p_term text) RETURNS SETOF customers
LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN QUERY EXECUTE format('SELECT * FROM customers WHERE %I = $1', p_column) USING p_term;
END;
$$;

-- Batches

CREATE FUNCTION recalculate_totals() RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  v_order_id bigint;
  v_total numeric;
  v_changed integer := 0;
BEGIN
  FOR v_order_id IN SELECT id FROM orders LOOP
    SELECT COALESCE(sum(quantity * unit_price), 0) INTO v_total
    FROM order_items WHERE order_id = v_order_id;
    UPDATE orders SET total = v_total WHERE id = v_order_id AND total <> v_total;
    IF FOUND THEN
      v_changed := v_changed + 1;
    END IF;
  END LOOP;
  RETURN v_changed;
END;
$$;

CREATE FUNCTION add_items(p_order_id bigint, p_skus text[]) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  v_sku text;
  v_product products;
  v_added integer := 0;
BEGIN
  IF p_skus IS NULL THEN
    RETURN 0;
  END IF;
  FOREACH v_sku IN ARRAY p_skus LOOP
    SELECT * INTO v_product FROM products WHERE sku = v_sku;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;
    BEGIN
      INSERT INTO order_items VALUES (p_order_id, v_product.id, 1, v_product.price);
      v_added := v_added + 1;
    EXCEPTION
      WHEN unique_violation OR foreign_key_violation THEN
        NULL;
    END;
  END LOOP;
  RETURN v_added;
END;
$$;

CREATE FUNCTION archive_batch(p_limit integer) RETURNS TABLE (moved integer, first_id bigint)
LANGUAGE plpgsql AS $$
BEGIN
  DROP TABLE IF EXISTS batch;
  CREATE TEMP TABLE batch AS SELECT id FROM jobs WHERE state = 'done' ORDER BY id LIMIT p_limit;
  SELECT count(*), min(id) INTO moved, first_id FROM batch;
  DELETE FROM jobs WHERE id IN (SELECT id FROM batch);
  RETURN NEXT;
END;
$$;

CREATE FUNCTION bulk_price(p_changes jsonb, OUT updated integer, OUT missing text[])
LANGUAGE plpgsql AS $$
DECLARE
  v_change record;
BEGIN
  updated := 0;
  missing := '{}';
  FOR v_change IN SELECT key, value FROM jsonb_each_text(p_changes) LOOP
    UPDATE products SET price = v_change.value::numeric WHERE sku = v_change.key;
    IF FOUND THEN
      updated := updated + 1;
    ELSE
      missing := array_append(missing, v_change.key);
    END IF;
  END LOOP;
END;
$$;

-- Cursors, records and helpers

CREATE FUNCTION first_product_over(p_price numeric) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  c CURSOR (minimum numeric) FOR SELECT sku FROM products WHERE price > minimum ORDER BY price;
  v_sku text;
BEGIN
  OPEN c(p_price);
  FETCH c INTO v_sku;
  CLOSE c;
  RETURN v_sku;
END;
$$;

CREATE FUNCTION sku_list() RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_list text := '';
  c CURSOR FOR SELECT sku FROM products ORDER BY sku;
BEGIN
  FOR r IN c LOOP
    v_list := v_list || r.sku || ',';
  END LOOP;
  RETURN rtrim(v_list, ',');
END;
$$;

CREATE FUNCTION order_age(p_order_id bigint) RETURNS interval LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_placed timestamptz;
BEGIN
  SELECT placed_at INTO v_placed FROM orders WHERE id = p_order_id;
  RETURN now() - v_placed;
END;
$$;

CREATE FUNCTION log(p_message text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO audit (message) VALUES (COALESCE(p_message, 'none'));
END;
$$;

CREATE FUNCTION is_vip(p_customer_id bigint) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM customers WHERE id = p_customer_id AND tier = 'gold');
END;
$$;

CREATE FUNCTION customer_discount(p_customer_id bigint) RETURNS numeric LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_tier text;
BEGIN
  SELECT tier INTO v_tier FROM customers WHERE id = p_customer_id;
  RETURN discount_for(v_tier);
END;
$$;

CREATE FUNCTION retry_insert(p_email text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
  v_id bigint;
BEGIN
  LOOP
    SELECT id INTO v_id FROM customers WHERE email = p_email;
    IF FOUND THEN
      RETURN v_id;
    END IF;
    BEGIN
      INSERT INTO customers (email) VALUES (p_email) RETURNING id INTO v_id;
      RETURN v_id;
    EXCEPTION
      WHEN unique_violation THEN
        NULL;
    END;
  END LOOP;
END;
$$;

CREATE FUNCTION factorial(p_n integer) RETURNS numeric LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF p_n > 20 THEN
    RAISE EXCEPTION 'too large';
  END IF;
  IF p_n IS NULL OR p_n <= 1 THEN
    RETURN 1;
  END IF;
  RETURN p_n * factorial(p_n - 1);
END;
$$;

CREATE FUNCTION payload_field(p_job_id bigint, p_field text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_payload jsonb;
BEGIN
  SELECT payload INTO STRICT v_payload FROM jobs WHERE id = p_job_id;
  RETURN v_payload ->> p_field;
END;
$$;

CREATE FUNCTION describe_job(p_job_id bigint)
RETURNS TABLE (state text, worker text, error text) LANGUAGE plpgsql STABLE AS $$
DECLARE
  j jobs;
BEGIN
  SELECT * INTO j FROM jobs WHERE jobs.id = p_job_id;
  IF j.id IS NULL THEN
    RETURN QUERY SELECT 'missing', NULL::text, NULL::text;
    RETURN;
  END IF;
  state := j.state;
  worker := j.worker;
  error := CASE WHEN j.state = 'failed' THEN COALESCE(j.last_error, 'unknown error') END;
  RETURN NEXT;
END;
$$;
