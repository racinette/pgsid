/** A schema whose tables hold a NULL in each place that takes one. */
export const RANDOM_SCHEMA = `
  CREATE TYPE mood AS ENUM ('up', 'down', 'flat');
  CREATE TYPE pair AS (a integer, b text);
  CREATE DOMAIN tag AS text;
  CREATE DOMAIN filled AS text NOT NULL;
  CREATE TABLE holds (id integer, f filled);
  INSERT INTO holds SELECT 1, h.f FROM (VALUES (1)) AS v (i) LEFT JOIN holds h ON h.id = v.i;
  CREATE FUNCTION leaves_out(OUT o filled) LANGUAGE plpgsql AS 'BEGIN END';
  CREATE FUNCTION none_of() RETURNS filled LANGUAGE sql AS 'SELECT f FROM holds WHERE false';
  CREATE FUNCTION fills(p text) RETURNS filled LANGUAGE plpgsql AS 'BEGIN RETURN p; END';
  CREATE FUNCTION rows_of(p integer) RETURNS SETOF integer LANGUAGE plpgsql AS
    'BEGIN IF p > 1 THEN RETURN NEXT 1; END IF; END';
  CREATE TABLE t (id integer PRIMARY KEY, n integer, s text NOT NULL, m mood, j jsonb NOT NULL DEFAULT 'null');
  CREATE TABLE u (id integer PRIMARY KEY, t_id integer, k text NOT NULL, w text);
  CREATE TABLE q (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, v text NOT NULL UNIQUE, z integer);
  CREATE TABLE quiet (id integer GENERATED ALWAYS AS IDENTITY, v text);
  CREATE FUNCTION skips() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END';
  CREATE TRIGGER quiet BEFORE INSERT ON quiet FOR EACH ROW EXECUTE FUNCTION skips();
  CREATE FUNCTION inner_of(p integer) RETURNS integer LANGUAGE plpgsql AS
    'BEGIN IF p > 1 THEN RETURN NULL; END IF; RETURN p; END';
  CREATE FUNCTION inner_or(p text) RETURNS text LANGUAGE plpgsql AS
    'BEGIN RETURN coalesce(p, ''none''); END';`

export const RANDOM_STATES: readonly string[] = [
  '',
  `INSERT INTO t VALUES (1, 1, 'a', 'up', '1'), (2, NULL, 'b', NULL, 'null'), (3, 3, 'up', 'down', '{}');
   INSERT INTO u VALUES (1, 1, 'a', NULL), (2, 9, 'b', 'w'), (3, NULL, 'x', 'x');
   INSERT INTO q (v, z) VALUES ('a', NULL), ('b', 2);`,
  `INSERT INTO t VALUES (2, NULL, 'a', NULL, 'null');`,
]

export interface RandomFunction {
  readonly sql: string
  readonly name: string
}

type Type = 'integer' | 'text' | 'boolean' | 'mood'

interface Variable {
  readonly name: string
  readonly type: Type
}

/** Bodies that run to an end, whatever they are called with. */
export class RandomBodies {
  private state: number
  private count = 0
  private depth = 0
  private counters = 0
  private handled = 0
  private declarations: string[] = []
  private variables: Variable[] = []
  private loops: { label: string; loop: boolean }[] = []
  private result: 'scalar' | 'out' | 'table' = 'scalar'
  private returns: Type = 'integer'
  private outs: readonly Variable[] = []

  constructor(seed: number) {
    this.state = seed
  }

  private next(limit: number): number {
    this.state = (this.state + 0x6d2b79f5) | 0
    let value = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) % limit
  }
  private pick<T>(items: readonly T[]): T {
    return items[this.next(items.length)]!
  }
  private chance(percent: number): boolean {
    return this.next(100) < percent
  }

  function(): RandomFunction {
    const name = `f${this.count++}`
    this.declarations = []
    this.loops = []
    this.depth = 0
    this.counters = 0
    this.result = this.pick(['scalar', 'scalar', 'out', 'table'])
    this.returns = this.pick(['integer', 'text', 'boolean', 'mood'])
    // Some names are those of columns too, which a statement refuses or takes by the directive.
    const args: Variable[] = [
      { name: 'p_n', type: 'integer' },
      { name: this.chance(15) ? 's' : 'p_s', type: 'text' },
      { name: 'p_m', type: 'mood' },
    ]
    this.outs =
      this.result === 'scalar'
        ? []
        : [
            { name: 'o_a', type: this.pick(['integer', 'text', 'boolean']) },
            { name: 'o_b', type: this.pick(['text', 'mood', 'integer']) },
            { name: 'o_c', type: 'text' },
          ]
    this.variables = [
      ...args,
      { name: 'v_n', type: 'integer' },
      { name: this.chance(15) ? 'k' : 'v_s', type: 'text' },
      { name: 'v_t', type: 'text' },
      { name: 'v_b', type: 'boolean' },
      { name: 'v_m', type: 'mood' },
      ...this.outs,
    ]
    const own = this.variables.slice(args.length, this.variables.length - this.outs.length)
    const spelled = (type: Type) =>
      type === 'text' ? this.pick(['text', 'tag', 'u.w%TYPE', 'varchar(3)', 'filled']) : type
    const declared = own.map((variable, index) => {
      const notNull = this.chance(8)
      const initial =
        notNull || this.chance(50)
          ? ` := ${notNull ? this.constant(variable.type) : this.expression(variable.type, 1, [...args, ...own.slice(0, index)])}`
          : ''
      return `${variable.name} ${spelled(variable.type)}${notNull ? ' NOT NULL' : ''}${initial};`
    })
    // A short body returns what a statement did before anything else hides it.
    const body = this.statements(this.chance(50) ? 1 + this.next(2) : 1 + this.next(5))
    const directive = this.pick([
      '',
      '',
      '',
      '#variable_conflict use_variable\n',
      '#variable_conflict use_column\n',
    ])
    const signature = args.map((arg) => `${arg.name} ${arg.type}`)
    const columns = this.outs.map((out) => `${out.name} ${out.type}`)
    const returns =
      this.result === 'scalar'
        ? `RETURNS ${this.returns}`
        : this.result === 'table'
          ? `RETURNS TABLE (${columns.join(', ')})`
          : ''
    const parameters =
      this.result === 'out'
        ? [...signature, ...columns.map((column) => `OUT ${column}`)]
        : signature
    const last = this.result === 'scalar' && this.chance(90) ? `\n${this.returning()}` : ''
    return {
      name,
      sql:
        `CREATE FUNCTION ${name}(${parameters.join(', ')}) ${returns} LANGUAGE plpgsql${this.chance(8) ? ' STRICT' : ''} AS $body$\n` +
        `${directive}DECLARE\n  r record;\n  w t%ROWTYPE;\n  c pair;\n  cur CURSOR FOR SELECT t.n FROM t ORDER BY id;\n  ${[...declared, ...this.declarations].join('\n  ')}\n` +
        `BEGIN\n${body}${last}\nEND;\n$body$;`,
    }
  }

  private constant(type: Type): string {
    switch (type) {
      case 'integer':
        return this.pick(['0', '1', '2', '3'])
      case 'text':
        return this.pick(["'a'", "'b'", "'up'", "''"])
      case 'boolean':
        return this.pick(['true', 'false'])
      case 'mood':
        return this.pick(["'up'", "'down'", "'flat'"])
    }
  }

  private variable(type: Type, from = this.variables): string | null {
    const known = from.filter((variable) => variable.type === type)
    return known.length > 0 ? this.pick(known).name : null
  }

  private expression(type: Type, depth = 2, from = this.variables): string {
    const name = this.variable(type, from)
    if (depth === 0 || this.chance(30)) {
      if (this.chance(10)) return 'NULL'
      return name !== null && this.chance(70) ? name : this.constant(type)
    }
    const again = (of: Type) => this.expression(of, depth - 1, from)
    if (this.chance(15)) return `COALESCE(${again(type)}, ${again(type)})`
    if (this.chance(12))
      return `CASE WHEN ${this.condition(depth - 1, from)} THEN ${again(type)}${this.chance(70) ? ` ELSE ${again(type)}` : ''} END`
    if (this.chance(6)) return `NULLIF(${again(type)}, ${this.constant(type)})`
    const whole = from === this.variables
    switch (type) {
      case 'integer':
        return this.pick([
          `(${again('integer')} + ${again('integer')})`,
          `length(${again('text')})`,
          `(SELECT count(*) FROM t WHERE t.n = ${again('integer')})`,
          `(SELECT t.n FROM t WHERE t.id = ${again('integer')})`,
          `(SELECT max(u.id) FROM u)`,
          `inner_of(${again('integer')})`,
          `(SELECT generate_series(1, ${again('integer')}) LIMIT 1)`,
          '(SELECT generate_series(1, 0))',
          `(${again('integer')} / ${again('integer')})`,
          ...(whole ? ['r.id', 'w.n', 'w.id', 'c.a', '(r.j)::integer', '(w.j)::integer'] : []),
        ])
      case 'text':
        return this.pick([
          `(${again('text')} || ${again('text')})`,
          `upper(${again('text')})`,
          `(${again('integer')})::text`,
          `(${again('mood')})::text`,
          `concat(${again('text')}, ${again('integer')})`,
          `inner_or(${again('text')})`,
          `fills(${again('text')})`,
          `(${again('text')})::filled`,
          'leaves_out()::text',
          'none_of()::text',
          '(SELECT h.f::filled FROM t LEFT JOIN holds h ON h.id = t.n LIMIT 1)',
          '(SELECT f FROM holds)',
          `(SELECT u.w FROM u WHERE u.id = ${again('integer')})`,
          `(SELECT string_agg(t.s, ',') FROM t)`,
          ...(whole ? ['r.s', 'w.s', 'c.b'] : []),
        ])
      case 'boolean':
        return this.condition(depth - 1, from)
      case 'mood':
        return this.pick([
          `(SELECT t.m FROM t WHERE t.id = ${again('integer')})`,
          `(${this.pick(["'up'", "'down'"])})::mood`,
          ...(whole ? ['w.m'] : []),
        ])
    }
  }

  private condition(depth = 1, from = this.variables): string {
    const type = this.pick(['integer', 'text', 'mood', 'boolean'] as const)
    const name = this.variable(type, from) ?? this.constant(type)
    if (depth > 0 && this.chance(35))
      return this.pick([
        `(${this.condition(depth - 1, from)} AND ${this.condition(depth - 1, from)})`,
        `(${this.condition(depth - 1, from)} OR ${this.condition(depth - 1, from)})`,
        `(NOT ${this.condition(depth - 1, from)})`,
        `(${this.condition(depth - 1, from)}) IS ${this.pick(['TRUE', 'NOT TRUE', 'UNKNOWN'])}`,
      ])
    const whole = from === this.variables
    return this.pick([
      `${name} IS NULL`,
      `${name} IS NOT NULL`,
      `${name} = ${this.constant(type)}`,
      `${name} <> ${this.constant(type)}`,
      `${name} IN (${this.constant(type)}, ${this.constant(type)})`,
      `${name} NOT IN (${this.constant(type)}, ${this.chance(30) ? 'NULL' : this.constant(type)})`,
      `${name} IS DISTINCT FROM ${this.chance(30) ? 'NULL' : this.constant(type)}`,
      `${name} IS NOT DISTINCT FROM ${this.chance(30) ? 'NULL' : this.constant(type)}`,
      `EXISTS (SELECT 1 FROM t WHERE t.n = ${this.variable('integer', from) ?? '1'})`,
      `${this.variable('integer', from) ?? '1'} > ${this.constant('integer')}`,
      `(${this.variable('integer', from) ?? '1'} = ${this.variable('integer', from) ?? '2'})`,
      `(${name} = ${this.constant(type)}) IS ${this.pick(['TRUE', 'NOT TRUE', 'FALSE', 'NOT FALSE', 'UNKNOWN'])}`,
      ...(whole
        ? [
            'FOUND',
            'NOT FOUND',
            'FOUND',
            `rows_of(${this.variable('integer', from) ?? '1'}) IS NOT NULL`,
            'r IS NULL',
            'w IS NOT NULL',
            'w IS NULL',
            'c IS NOT NULL',
            'r.id IS NULL',
            'w.n = 1',
            'c.a IS NOT NULL',
          ]
        : []),
      this.variable('boolean', from) ?? 'true',
    ])
  }

  private statements(count: number): string {
    this.depth++
    const lines = Array.from({ length: count }, () => this.statement())
    this.depth--
    return lines.join('\n')
  }

  private assignable(): Variable {
    return this.pick(this.variables)
  }

  private statement(): string {
    const target = this.assignable()
    const nested = this.depth < 3
    const block = () => this.statements(1 + this.next(3))
    const choice = this.next(nested ? 30 : 17)
    switch (choice) {
      case 0:
      case 1:
      case 2:
        return `${target.name} := ${this.expression(target.type)};`
      case 3: {
        const n = this.variable('integer')!
        const s = this.variable('text')!
        return this.pick([
          `SELECT t.n, t.s INTO ${n}, ${s} FROM t WHERE t.id = ${this.expression('integer', 1)};`,
          `SELECT t.s INTO STRICT ${s} FROM t WHERE t.id = ${this.expression('integer', 1)};`,
          `SELECT t.id INTO ${n} FROM t LEFT JOIN u ON u.t_id = t.id ORDER BY t.id LIMIT 1;`,
          `SELECT count(*), max(t.s) INTO ${n}, ${s} FROM t;`,
          `SELECT u.id, t.s INTO ${n}, ${s} FROM t LEFT JOIN u ON u.t_id = t.id ORDER BY t.id DESC LIMIT 1;`,
          `SELECT ${this.expression('integer')}, ${this.expression('text')} INTO ${n}, ${s};`,
          `SELECT ${this.expression('integer', 1)} INTO ${n} WHERE ${this.condition()};`,
          `SELECT k INTO ${s} FROM u WHERE id = ${n};`,
          `SELECT 1, 'a' INTO ${n};`,
          `${n} := rows_of(${this.expression('integer', 1)});`,
          `SELECT 1 INTO ${n}, ${s};`,
        ])
      }
      case 4:
        return this.pick([
          `SELECT * INTO r FROM t WHERE t.id = ${this.expression('integer', 1)};`,
          `SELECT * INTO w FROM t WHERE t.id = ${this.expression('integer', 1)};`,
          `SELECT t.id, u.w AS s, t.j INTO r FROM t LEFT JOIN u ON u.t_id = t.id ORDER BY t.id LIMIT 1;`,
          `SELECT ${this.expression('integer', 1)}, ${this.expression('text', 1)} INTO c;`,
          `c := ROW(${this.expression('integer', 1)}, ${this.expression('text', 1)});`,
          `c := NULL;`,
          `r := w;`,
          `w := r;`,
          `r := ROW(${this.expression('integer', 1)}, ${this.expression('text', 1)});`,
          `c.a := ${this.expression('integer', 1)};`,
          `w.s := ${this.expression('text', 1)};`,
          `r.s := ${this.expression('text', 1)};`,
        ])
      case 5: {
        const n = this.variable('integer')!
        const v = this.expression('text', 1)
        return this.pick([
          `INSERT INTO q (v, z) VALUES (${v}, ${this.expression('integer', 1)}) RETURNING id INTO ${n};`,
          `INSERT INTO q (v) VALUES (${v}) ON CONFLICT DO NOTHING RETURNING id INTO ${n};`,
          `INSERT INTO q (v) VALUES (${v}) ON CONFLICT (v) DO UPDATE SET z = 1 RETURNING z INTO ${n};`,
          `INSERT INTO q (v) VALUES (${v}) ON CONFLICT (v) DO UPDATE SET z = 1 WHERE q.z > 1 RETURNING z INTO ${n};`,
          `INSERT INTO q (v) SELECT t.s FROM t WHERE t.id = ${n} RETURNING id INTO ${n};`,
          `INSERT INTO quiet (v) VALUES (${v}) RETURNING id INTO ${n};`,
          `UPDATE q SET z = ${this.expression('integer', 1)} WHERE id = ${n} RETURNING z INTO ${n};`,
          `DELETE FROM q WHERE z = ${n};`,
          `INSERT INTO q (v) VALUES (${v});`,
          `INSERT INTO q (v) VALUES (${v}) RETURNING * INTO r;`,
        ])
      }
      case 6:
        return `PERFORM 1 FROM t WHERE t.n = ${this.expression('integer', 1)};`
      case 7:
        return this.pick([
          `GET DIAGNOSTICS ${this.variable('integer')!} = ROW_COUNT;`,
          `EXECUTE 'SELECT NULL::integer, 1' INTO ${this.variable('integer')!}, ${this.variable('integer')!};`,
          `EXECUTE 'SELECT 1';`,
          `RAISE NOTICE '%', ${this.variable('text')!};`,
          `ASSERT ${this.condition()};`,
          'NULL;',
          `OPEN cur; FETCH cur INTO ${this.variable('integer')!}; CLOSE cur;`,
          `v_b := cur IS NULL;`,
          `v_t := cur::text;`,
        ])
      case 8:
        return `IF ${this.condition()} THEN RAISE EXCEPTION 'stop'; END IF;`
      case 9:
      case 10:
        return `IF ${this.condition()} THEN ${this.returning()} END IF;`
      case 11:
        return this.result === 'scalar'
          ? `${target.name} := ${this.expression(target.type)};`
          : this.outs.map((out) => `${out.name} := ${this.expression(out.type)};`).join(' ')
      case 12:
        if (this.result !== 'table') return `v_t := ${this.expression('text')};`
        return this.pick([
          'RETURN NEXT;',
          `RETURN QUERY SELECT ${this.outs.map((out) => `(${this.expression(out.type)})::${out.type}`).join(', ')};`,
          `RETURN QUERY SELECT ${this.outs.map((out) => `(${this.expression(out.type, 1)})::${out.type}`).join(', ')} WHERE ${this.condition()};`,
          `RETURN QUERY VALUES ${[0, 1].map(() => `(${this.outs.map((out) => `(${this.expression(out.type, 1)})::${out.type}`).join(', ')})`).join(', ')};`,
          ...(this.outs[0]!.type === 'integer' && this.outs[1]!.type === 'text'
            ? ['RETURN QUERY SELECT u.id, u.k, u.w FROM t LEFT JOIN u ON u.t_id = t.id;']
            : []),
        ])
      case 13:
      case 14: {
        const inside = this.loops.filter(({ loop }) => loop)
        if (inside.length === 0) return `v_b := ${this.expression('boolean')};`
        const { label } = this.pick(this.loops)
        const named = this.chance(50)
        const kind =
          named && !this.loops.find((each) => each.label === label)!.loop
            ? 'EXIT'
            : this.pick(['EXIT', 'CONTINUE'])
        return `${kind}${named ? ` ${label}` : ''} WHEN ${this.condition()};`
      }
      case 15:
        return `v_b := ${this.condition(2)};`
      case 16:
        return `${target.name} := ${this.expression(target.type)};`
      case 17:
      case 18:
      case 19:
        return `IF ${this.condition()} THEN\n${block()}\n${this.chance(30) ? `ELSIF ${this.condition()} THEN\n${block()}\n` : ''}${this.chance(60) ? `ELSE\n${block()}\n` : ''}END IF;`
      case 20:
      case 21: {
        const type = this.pick(['integer', 'text', 'mood'] as const)
        const subject = this.chance(70) ? this.variable(type)! : this.expression(type, 1)
        return `CASE ${subject}\nWHEN ${this.constant(type)} THEN\n${block()}\nWHEN ${this.constant(type)}, ${this.constant(type)} THEN\n${block()}\n${this.chance(80) ? `ELSE\n${block()}\n` : ''}END CASE;`
      }
      case 22:
      case 23:
      case 24:
        return this.loop()
      case 25: {
        const label = `b${this.counters++}`
        this.loops.push({ label, loop: false })
        const inner = this.chance(40) ? `DECLARE ${target.name} ${target.type};\n` : ''
        const text = `<<${label}>>\n${inner}BEGIN\n${block()}\nEND;`
        this.loops.pop()
        return text
      }
      default: {
        this.handled++
        const handler = this.chance(40)
          ? this.returning()
          : this.chance(50)
            ? `${this.variable('text')!} := ${this.pick(['SQLERRM', 'SQLSTATE'])};`
            : block()
        this.handled--
        const failing = this.pick([
          `v_n := ${this.constant('integer')} / 0;`,
          `v_n := ${this.variable('text')!}::integer;`,
          `RAISE EXCEPTION 'raised';`,
          `v_n := 1 / ${this.variable('integer')!};`,
          `SELECT t.id, 'long text' INTO ${this.variable('integer')!}, v_m FROM t;`,
          '',
        ])
        return `BEGIN\n${block()}\n${failing}\n${this.chance(40) ? block() : ''}\nEXCEPTION WHEN ${this.pick(['OTHERS', 'OTHERS', 'division_by_zero'])} THEN\n${handler}\nEND;`
      }
    }
  }

  private loop(): string {
    const label = `l${this.counters++}`
    const counter = `n_${label}`
    this.declarations.push(`${counter} integer := 0;`)
    this.loops.push({ label, loop: true })
    const body = this.statements(1 + this.next(3))
    this.loops.pop()
    const count = `${counter} := ${counter} + 1;`
    const heads = [
      `FOR ${this.pick(['i', 'v_n'])} IN 1..${this.pick(['0', '2', 'least(p_n, 3)'])} LOOP`,
      `FOR r IN SELECT * FROM ${this.pick(['t', 'u'])} ORDER BY id LOOP`,
      `FOR w IN SELECT * FROM t WHERE t.n = ${this.variable('integer')!} ORDER BY id LOOP`,
      `FOR ${this.variable('integer')!}, ${this.variable('text')!} IN SELECT t.n, t.s FROM t ORDER BY id LOOP`,
      `FOREACH ${this.variable('text')!} IN ARRAY ARRAY['a', NULL, 'b'] LOOP`,
      `FOR r IN cur LOOP`,
      `FOR r IN EXECUTE 'SELECT 1 AS id, NULL::text AS s' LOOP`,
      `WHILE ${counter} < 3 AND ${this.condition()} LOOP`,
    ]
    if (this.chance(20))
      return `<<${label}>>\nLOOP\n${count}\nEXIT WHEN ${counter} > 3;\n${body}\nEND LOOP;`
    return `<<${label}>>\n${this.pick(heads)}\n${count}\n${body}\nEND LOOP;`
  }

  private returning(): string {
    if (this.result === 'scalar') {
      if (this.returns === 'text' && this.handled > 0 && this.chance(40))
        return `RETURN ${this.pick(['SQLERRM', 'SQLSTATE'])};`
      return `RETURN ${this.chance(50) ? this.variable(this.returns)! : this.expression(this.returns)};`
    }
    if (this.result === 'table')
      return this.pick(['RETURN;', 'RETURN NEXT;', 'RETURN NEXT; RETURN;'])
    return 'RETURN;'
  }
}
