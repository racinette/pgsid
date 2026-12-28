import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import { writeGoModule } from '../support/go-module.js'
import {
  expectedSets,
  literalAnswer,
  literalSetExpressions,
  literalSetFixture,
  literalSetQueries,
  literalTexts,
  numbered,
  numberSets,
} from '../support/literal-set-cases.js'

// The types of a project's lists of values, held against what the server makes of the same texts, and the queries that
// take and give their values.

const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const database = `pgsid_enc_probe_literals_go_${process.pid}`
const urlOf = (name?: string): string => {
  const url = new URL(serverUrl!)
  if (name) url.pathname = `/${name}`
  return url.href
}
const pascal = (name: string): string =>
  name.replace(/(?:^|_)([a-z0-9])/gu, (_, letter: string) => letter.toUpperCase())

// The parts of names that are not the values with a capital.
const named = new Map([
  ['', 'Unnamed'],
  ['a-b', 'AB'],
  ['-1', 'N1'],
  ['1st', 'N1st'],
  ['type', 'TypeValue'],
  ['with space', 'WithSpace'],
  ['__proto__', 'Proto'],
  ['é', 'Unnamed'],
  ['x  ', 'X'],
  ['-', 'Unnamed'],
  ['+', 'Unnamed'],
])
const sets = Object.entries(expectedSets).flatMap(([name, members]) =>
  members ? [{ name, type: pascal(name), members }] : [],
)
const numbers = new Set(Object.keys(numberSets))
const constants = sets.flatMap(({ name, type, members }) =>
  members
    .filter((member) => !member.startsWith('~'))
    .map((member) => ({
      type,
      member,
      constant: `${type}${numbers.has(name) ? `N${member.replace('-', 'Minus')}` : (named.get(member) ?? pascal(member))}${numbered.get(`${name} ${member}`) ?? ''}`,
    })),
)

const goTest = (parsers: ReadonlyMap<string, boolean>) => `package held

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"

	"example.com/literals/generated/db/app"
	support "example.com/literals/generated/queries/pgsid/pgx"
	exprs "example.com/literals/generated/expressions/held"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/racinette/pgsid/go"
)

type answer struct{ Text, Code, Message *string }

func some[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }
func must[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}
func same(t *testing.T, got, want any) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, not %v", got, want)
	}
}
func failure(err error) string {
	var server *pgconn.PgError
	var refused *pgsid.SQLError
	switch {
	case err == nil:
		return "taken"
	case errors.As(err, &server):
		return "sent: " + server.Code + " " + server.Message
	case errors.As(err, &refused):
		return refused.SQLState() + " " + refused.Message()
	}
	return err.Error()
}

type session struct {
	ctx      context.Context
	conn     *pgx.Conn
	q        *Queries
	settings pgsid.Settings
}

func connect(t *testing.T) session {
	ctx := context.Background()
	conn := must(pgx.Connect(ctx, os.Getenv("PGSID_LITERALS")))
	t.Cleanup(func() { conn.Close(ctx) })
	if err := support.RegisterTypes(ctx, conn); err != nil {
		t.Fatal(err)
	}
	connection := must(pgsid.Connect(ctx, conn, pgsid.Settings{}))
	return session{ctx, conn, New(connection), connection.Settings()}
}

func reads[D any](parse func(string) (D, error)) func(string) (string, error) {
	return func(text string) (string, error) {
		value, err := parse(text)
		if err != nil {
			return "", err
		}
		return fmt.Sprint(value), nil
	}
}
func with[D any](settings pgsid.Settings, parse func(pgsid.Settings, string) (D, error)) func(string) (D, error) {
	return func(text string) (D, error) { return parse(settings, text) }
}

func TestReadsAsTheServerDoes(t *testing.T) {
	settings := connect(t).settings
	var cases map[string][]struct {
		Text   string
		Answer answer
	}
	if err := json.Unmarshal(must(os.ReadFile("../../../cases.json")), &cases); err != nil {
		t.Fatal(err)
	}
	var undecided []string
	for name, read := range map[string]func(string) (string, error){
${sets
  .filter(({ type }) => parsers.has(type))
  .map(
    ({ name, type }) =>
      `		"${name}": reads(${parsers.get(type) ? `with(settings, app.Parse${type})` : `app.Parse${type}`}),`,
  )
  .join('\n')}
		"users.status": reads(app.ParseUsersStatus),
		"users.priority": reads(app.ParseUsersPriority),
		"users.rank": reads(app.ParseUsersRank),
		"users.code": reads(app.ParseUsersCode),
	} {
		for _, item := range cases[name] {
			var got string
			var err error
			if panicked(func() { got, err = read(item.Text) }) {
				undecided = append(undecided, name+" "+item.Text)
				continue
			}
			switch {
			case item.Answer.Message != nil:
				got = failure(err)
				same(t, name+" "+item.Text+": "+got, name+" "+item.Text+": "+*item.Answer.Code+" "+*item.Answer.Message)
			case item.Answer.Code != nil:
				same(t, name+" "+item.Text+": "+strings.Fields(failure(err))[0], name+" "+item.Text+": "+*item.Answer.Code)
			default:
				same(t, name+" "+item.Text+": "+got+failure(err), name+" "+item.Text+": "+*item.Answer.Text+"taken")
			}
		}
		if len(cases[name]) == 0 {
			t.Errorf("%s has no cases", name)
		}
	}
	// A comparison under a collation the catalog does not decide.
	same(t, undecided, []string{"folded_open a", "folded_open A"})
}

// A number is read as its text is.
func alike[N int16 | int32 | int64, D comparable](t *testing.T, from func(N) (D, error), parse func(string) (D, error)) {
	t.Helper()
	for _, number := range []int64{-32768, -5, -1, 0, 1, 2, 3, 9, 10, 22, 30, 9007199254740992, 9007199254740993} {
		value := N(number)
		if int64(value) != number {
			continue
		}
		got, err := from(value)
		want, refusal := parse(fmt.Sprint(number))
		same(t, []any{number, got, failure(err)}, []any{number, want, failure(refusal)})
	}
}
func TestTakesANumber(t *testing.T) {
	settings := connect(t).settings
	alike(t, app.PriorityFrom, app.ParsePriority)
	alike(t, app.BigFrom, app.ParseBig)
	// A domain has the function's name.
	var _ app.SmallFrom
	alike(t, app.SmallFrom_, app.ParseSmall)
	alike(t, app.FewFrom, app.ParseFew)
	alike(t, app.ToldIntFrom, app.ParseToldInt)
	alike(t, func(value int32) (app.Brief, error) { return app.BriefFrom(settings, value) }, with(settings, app.ParseBrief))
	alike(t, app.UsersPriorityFrom, app.ParseUsersPriority)
	alike(t, app.UsersRankFrom, app.ParseUsersRank)
	same(t, []any{app.MustPriorityFrom(1), app.MustUsersRankFrom(-5), app.MustBriefFrom(settings, 3)}, []any{app.PriorityN1, app.UsersRankNMinus5, app.BriefN3})
	same(t, panicked(func() { app.MustPriorityFrom(7) }), true)
}
func panicked(work func()) (stopped bool) {
	defer func() { stopped = recover() != nil }()
	work()
	return false
}

func TestHasAConstantOfEachValue(t *testing.T) {
	for _, each := range []struct{ got interface{ String() string; Key() string; IsValid() bool }; want string }{
${constants.map(({ constant, member }) => `		{app.${constant}, ${JSON.stringify(member)}},`).join('\n')}
	} {
		same(t, fmt.Sprint(each.got.String(), each.got.Key(), each.got.IsValid()), fmt.Sprint(each.want, each.want, true))
	}
}

func words(value app.Status) string {
	switch value {
	case app.StatusActive:
		return "a"
	case app.StatusBanned:
		return "b"
	}
	return "none"
}

func TestBehavesAsAValue(t *testing.T) {
	settings := connect(t).settings
	same(t, words(app.StatusBanned)+words(app.Status{}), "bnone")
	// The order is that of the type beneath, whatever that of the list.
	same(t, []int{app.BigNMinus1.Compare(app.BigN9), app.BigN10.Compare(app.BigN9), app.BigN9.Compare(app.BigN9), app.Big{}.Compare(app.BigNMinus1), app.HiHigh.Compare(app.HiMid)}, []int{-1, 1, 0, -1, 1})
	same(t, app.StatusActive.Equal(app.MustParseStatus("active")) && !app.StatusActive.Equal(app.StatusBanned), true)
	same(t, []any{app.StatusActive.Base(), app.PriorityNMinus1.Base(), app.HiMid.Base(), app.SubStatusActive.Base(), app.HighestHigh.Base(), app.FewN2.Base()}, []any{"active", int32(-1), app.LevelMid, app.StatusActive, app.HiHigh, app.MustNewBelowTen(2)})
	same(t, map[app.Status]int{app.StatusActive: 1}[app.StatusActive], 1)
	same(t, []string{app.MarksSignUnnamed.Key(), app.MarksSignUnnamed2.Key()}, []string{"-", "+"})
	// As JSON, a value is the one beneath.
	same(t, string(must(json.Marshal([]any{app.StatusActive, app.PriorityNMinus1, app.HiMid, map[app.Status]int{app.StatusActive: 1}}))), ${JSON.stringify('["active",-1,"mid",{"active":1}]')})
	var held struct {
		S app.Status
		P *app.Priority
		H app.Hi
		N app.Status
		M map[app.Priority]int
		U app.UsersStatus
	}
	if err := json.Unmarshal([]byte(${JSON.stringify('{"S":"active","P":-1,"H":"mid","N":null,"M":{"1":2},"U":"banned"}')}), &held); err != nil {
		t.Fatal(err)
	}
	same(t, []any{held.S, *held.P, held.H, held.N, held.M[app.PriorityN1], held.U}, []any{app.StatusActive, app.PriorityNMinus1, app.HiMid, app.Status{}, 2, app.UsersStatusBanned})
	same(t, failure(json.Unmarshal([]byte("\\"low\\""), &held.H)), "23514 value for domain app.hi violates check constraint \\"hi_check\\"")
	same(t, failure(json.Unmarshal([]byte("\\"gone\\""), &held.U)), "23514 \\"gone\\" is not a value the CHECKs of app.users.status admit")
	// The zero value is no value, and is refused.
	for _, zero := range []any{app.Status{}, app.Priority{}, app.UsersStatus{}} {
		_, err := json.Marshal(zero)
		if err == nil || !strings.Contains(err.Error(), "zero value") {
			t.Errorf("%T: %v", zero, err)
		}
	}
	same(t, []any{app.Status{}.IsValid(), app.Status{}.Key(), app.UsersPriority{}.IsValid()}, []any{false, "\\x00", false})
	_, err := app.ParseUsersPriority("7")
	same(t, failure(err), "23514 7 is not a value the CHECKs of app.users.priority admit")
	// In a container a text is read through the domain's checks, which names the one that refuses it.
	list := must(pgsid.ParseArray1[app.Priority](settings, "{1,NULL,-1}"))
	made := must(pgsid.NewArray1([]pgsid.Null[app.Priority]{some(app.PriorityN1), {}, some(app.PriorityNMinus1)}))
	same(t, []any{must(list.Equal(made)), must(list.Compare(must(pgsid.NewArray1([]pgsid.Null[app.Priority]{some(app.PriorityN0)}))))}, []any{true, 1})
	for text, constraint := range map[string]string{"{active}": "b_ck", "{nope}": "a_ck"} {
		_, err := pgsid.ParseArray1[app.Short](settings, text)
		same(t, failure(err), "23514 value for domain app.short violates check constraint \\""+constraint+"\\"")
	}
	_, err = pgsid.ParseArray1[app.SetStatus](settings, "{NULL}")
	same(t, failure(err), "23502 domain app.set_status does not allow null values")
	// Its checks, asked by name.
	evaluated := must(app.EvaluateAppStatusDomainChecks(settings, app.AppStatusCheckInput{Value: pgsid.KnownCheckValue(app.StatusActive)}))
	result, failed := evaluated[0].Result()
	same(t, []any{len(evaluated), result.V, failed}, []any{1, true, nil})
	for _, each := range must(app.EvaluateAppUsersChecks(settings, app.AppUsersCheckInput{Status: pgsid.KnownCheckValue(app.UsersStatusActive)})) {
		if result, failed := each.Result(); each.Constraint() == "users_status_check" && (!result.V || failed != nil) {
			t.Errorf("%v %v", result, failed)
		}
	}
}

func TestSendsAndReads(t *testing.T) {
	s := connect(t)
	ctx, q, settings := s.ctx, s.q, s.settings
	user := PutUserParams{
		Id: 1, Status: some(app.UsersStatusActive), Priority: some(app.UsersPriorityNMinus1), Rank: some(app.UsersRankN9007199254740993),
		Code: some(app.UsersCodeUnnamed), Role: some(app.StatusBanned), Weight: some(app.PriorityN1),
	}
	put := must(q.PutUser(ctx, user))
	same(t, []any{put.Status, put.Priority, put.Rank, put.Code, put.Role, put.Weight}, []any{user.Status, user.Priority, user.Rank, user.Code, user.Role, user.Weight})
	// A row of the table and a query that passes its columns through give the columns' types.
	held := must(pgx.CollectExactlyOneRow(must(s.conn.Query(ctx, "SELECT * FROM app.users")), pgx.RowToStructByName[app.Users]))
	read := must(q.GetUsers(ctx))[0]
	same(t, []any{held.Status, held.Priority, held.Role}, []any{read.Status, read.Priority, read.Role})
	_, err := q.PutUser(ctx, PutUserParams{Id: 2, Status: some(app.UsersStatus{})})
	if err == nil || !strings.Contains(err.Error(), "zero value of app.users.status") {
		t.Errorf("a zero value: %v", err)
	}
	shown := must(q.Shown(ctx))[0]
	same(t, []any{shown.Status, shown.Role, shown.Joined}, []any{user.Status, user.Role, app.Users{}.Status})
	same(t, app.Shown{Status: user.Status, Role: user.Role}, app.Shown{Status: shown.Status, Role: shown.Role})
	// A CHECK ties another column to the value.
	must(s.conn.Exec(ctx, "INSERT INTO app.parcels VALUES (1, 'active', NULL), (2, 'banned', 'x'); INSERT INTO app.crates VALUES (1, 1, 'x'), (2, -1, NULL); INSERT INTO app.boxes VALUES (1, 'x', 'x'), (2, 'y', NULL)"))
	parcels, crates, boxes := must(q.Parcels(ctx)), must(q.Crates(ctx)), must(q.Boxes(ctx))
	same(t, []any{parcels[0].Parcels, parcels[1].Parcels, crates[0].Crates, crates[1].Crates, boxes[0].Boxes, boxes[1].Boxes}, []any{
		ParcelsParcelsActive{State: app.StatusActive}, ParcelsParcelsBanned{At: "x"}, CratesCratesMark1{At: "x"}, CratesCratesOther{Mark: app.PriorityNMinus1}, BoxesBoxesX{At: "x"}, BoxesBoxesY{},
	})
	var refusal *pgsid.CheckViolation
	same(t, errors.As(q.PutParcel(ctx, PutParcelParams{Id: 3, State: app.StatusActive, At: some("x")}), &refusal), true)
	// A value compared is any text.
	same(t, len(must(q.OfStatus(ctx, OfStatusParams{Status: some("active")}))), 1)
	same(t, len(must(q.OfStatus(ctx, OfStatusParams{Status: some("nope")}))), 0)

	var order app.OrdersStatus = must(q.PutOrder(ctx, PutOrderParams{Id: 1, Status: app.OrdersStatusActive})).Status
	var active app.OrdersStatus = must(q.ActiveOrders(ctx))[0].Status
	var both app.OrdersStatus = must(q.BothStatuses(ctx))[1].Status
	same(t, []any{order, active, both}, []any{app.OrdersStatusActive, app.OrdersStatusActive, app.OrdersStatusActive})
	// The union of two lists is of neither column.
	must(s.conn.Exec(ctx, "INSERT INTO app.archive VALUES (1, 'gone')"))
	all := must(q.AllStatuses(ctx))
	same(t, []any{all[0].Status, all[1].Status}, []any{AllStatusesStatusActive, AllStatusesStatusGone})
	same(t, must(ParseAllStatusesStatus("banned")), AllStatusesStatusBanned)
	// A parameter written to two columns has the type beneath, and is judged by the checks of both.
	if err := q.PutBoth(ctx, PutBothParams{Id: 7, Status: "gone"}); err != nil {
		t.Error(err)
	}
	err = q.PutBoth(ctx, PutBothParams{Id: 8, Status: "active"})
	var violation *pgsid.CheckViolation
	same(t, errors.As(err, &violation), false)
	same(t, strings.HasPrefix(failure(err), "sent: 23514 "), true)

	list := must(pgsid.NewArray1([]pgsid.Null[app.Priority]{some(app.PriorityN1), {}}))
	pair := must(app.NewPair(settings, app.PairFields{State: some(app.StatusActive), Many: some(list)}))
	span := must(app.NewSpan(pgsid.Inclusive(app.PriorityN0), pgsid.Inclusive(app.PriorityN1)))
	back := must(q.Roles(ctx, RolesParams{Many: some(list), Span: some(span), Pair: some(pair)}))
	same(t, []any{back.Many.V.IsIdentical(list), back.Span.V.String(), app.PairIsIdentical(back.Pair.V, pair)}, []any{true, span.String(), true})
	same(t, must(q.TypedRole(ctx, TypedRoleParams{Role: some(app.StatusActive)})).Role, "active")
	up := must(q.CastSub(ctx, CastSubParams{V: some(app.SubStatusActive)}))
	same(t, []any{up.V.V, up.Up.V}, []any{app.SubStatusActive, app.StatusActive})
	given := EmptyParams{V: some(app.EmptyUnnamed), Hi: some(app.HiMid), Later: some(app.LaterA), Big: some(app.BigN9007199254740993)}
	row := must(q.Empty(ctx, given))
	same(t, []any{row.V, row.Hi, row.Later, row.Big}, []any{given.V, given.Hi, given.Later, given.Big})
	// A stored value may be one that a check added later refuses, which has no constant.
	var stored app.Later
	if err := s.conn.QueryRow(ctx, "SELECT 'b'::text").Scan(&stored); err != nil {
		t.Fatal(err)
	}
	given.Later = some(stored)
	_, err = q.Empty(ctx, given)
	same(t, stored.String()+" "+failure(err), "b sent: 23514 value for domain app.later violates check constraint \\"z_ck\\"")
	// Values the CHECKs have come to admit since.
	var status app.Status
	err = s.conn.QueryRow(ctx, "SELECT 'new'::text").Scan(&status)
	if err == nil || !strings.Contains(err.Error(), "\\"new\\" is not a value the CHECKs of app.status admitted when this code was generated, which must be generated again") {
		t.Errorf("a new value: %v", err)
	}
	same(t, must(exprs.IsActive(settings, exprs.IsActiveParams{V: some(app.StatusActive)})), some(true))
	same(t, must(exprs.NextPriority(settings, exprs.NextPriorityParams{V: some(app.PriorityNMinus1)})), some(int32(0)))
}
`

const mistakes: Readonly<Record<string, string>> = {
  'a text for a value of a domain': 'var _ app.Status = "active"',
  'a value of another domain of one list': 'var _ app.Status = app.StandingActive',
  'a value of a column for one of another': 'var _ app.UsersStatus = app.OrdersStatusActive',
  'a value that is none of the list': 'var _ = app.StatusNope',
  'a number of a list of texts': 'var _ = app.StatusFrom',
  'a number out of the range of its type': 'var _, _ = app.PriorityFrom(3000000000)',
  'a value the server may refuse': 'var _ = app.LaterB',
  'a reader of a domain with a check left to the server': 'var _ = app.ParseAsked',
}

const goBinary = process.env['PGSID_GO_BINARY'] ?? 'go'
const goAvailable = spawnSync(goBinary, ['version'], { encoding: 'utf8' }).status === 0
const over = async <T>(work: (client: Client) => Promise<T>, name?: string): Promise<T> => {
  const client = new Client({ connectionString: urlOf(name) })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}
const config = `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    go:
      schema: { outDir: generated/db }
      queries:
        out:
          queries: generated/queries
      expressions:
        out:
          expressions: generated/expressions
`

describe.skipIf(!serverUrl || !goAvailable)('literal sets in Go', () => {
  let root: string
  const run = (...args: string[]): Promise<{ output: string; failed: boolean }> =>
    promisify(execFile)(goBinary, args, {
      cwd: root,
      env: {
        ...process.env,
        GOCACHE: join(sharedTempDirectory, 'pgsid-codegen-go-cache'),
        GOTOOLCHAIN: 'local',
        PGSID_LITERALS: `${urlOf(database)}?client_encoding=UTF8`,
      },
      timeout: 540_000,
      maxBuffer: 64 * 1024 * 1024,
    }).then(
      ({ stdout, stderr }) => ({ output: stdout + stderr, failed: false }),
      (error: { stdout?: string; stderr?: string }) => ({
        output: (error.stdout ?? '') + (error.stderr ?? ''),
        failed: true,
      }),
    )
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-go-literals-'))
    await over((client) =>
      client.query(`CREATE DATABASE ${database} ENCODING 'UTF8' LOCALE 'C' TEMPLATE template0`),
    )
    await over((client) => client.query(literalSetFixture), database)
    await writeGoModule(root, 'example.com/literals')
    await mkdir(join(root, 'queries'))
    await mkdir(join(root, 'expressions'))
    await writeFile(join(root, 'schema.sql'), literalSetFixture)
    await writeFile(join(root, 'queries/held.sql'), literalSetQueries)
    await writeFile(join(root, 'expressions/held.sql'), literalSetExpressions)
    await writeFile(join(root, 'pgsid.yaml'), config)
    await buildProject({ baseDirectory: root })
  }, 300_000)
  afterAll(async () => {
    await over((client) => client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`))
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('reads, sends and compares the values as the server does', async () => {
    const source = await readFile(join(root, 'generated/db/app/schema.go'), 'utf8')
    const parsers = new Map(
      [...source.matchAll(/^func Parse(\w+)\((settings )?/gmu)].map(([, type, settings]) => [
        type!,
        settings !== undefined,
      ]),
    )
    expect(sets.filter(({ type }) => !parsers.has(type)).map(({ name }) => name)).toEqual(['asked'])
    const cases: Record<string, unknown> = {}
    await over(async (client) => {
      for (const { name, type } of sets) {
        if (!parsers.has(type)) continue
        const answers = []
        for (const text of literalTexts)
          answers.push({ text, answer: await literalAnswer(client, name, text) })
        cases[name] = answers
      }
      for (const column of ['status', 'priority', 'rank', 'code']) {
        const answers = []
        for (const text of literalTexts)
          answers.push({
            text,
            answer: await client
              .query({
                text: `INSERT INTO app.users (id, ${column}) VALUES (9, $1)
                  ON CONFLICT (id) DO UPDATE SET ${column} = excluded.${column} RETURNING ${column}::text AS text`,
                values: [text],
              })
              .then(
                ({ rows }) => rows[0] as object,
                // A text longer than the column's length is none of its values, whichever refusal comes first.
                ({ code }: { code: string }) => ({ code: column === 'code' ? '23514' : code }),
              ),
          })
        cases[`users.${column}`] = answers
      }
      await client.query('DELETE FROM app.users')
    }, database)
    await writeFile(join(root, 'cases.json'), JSON.stringify(cases))
    await writeFile(join(root, 'generated/queries/held/literals_test.go'), goTest(parsers))
    expect(await run('vet', './...')).toEqual({ output: '', failed: false })
    const result = await run('test', '-count=1', './generated/queries/held')
    if (result.failed) throw new Error(`Go tests failed:\n${result.output}`)
  }, 600_000)

  it('lets the compiler refuse what no value of a list is', async () => {
    for (const [title, body] of Object.entries(mistakes)) {
      const directory = join(root, 'mistaken')
      await mkdir(directory, { recursive: true })
      await writeFile(
        join(directory, 'mistaken.go'),
        `package mistaken\n\nimport "example.com/literals/generated/db/app"\n\n${body}\n`,
      )
      const { output, failed } = await run('build', './mistaken')
      expect([title, failed, output.trimEnd().split('\n').length]).toEqual([title, true, 2])
    }
    await rm(join(root, 'mistaken'), { recursive: true })
  }, 600_000)
})
