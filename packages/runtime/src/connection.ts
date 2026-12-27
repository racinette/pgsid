import { connectionSettingsQuery } from './connection-query.js'
import type { Collation } from './pg/collation.js'
import {
  queryResult,
  type DriverError,
  type Queryable,
  type Result,
  type SqlError,
} from './queryable.js'
import { defaultOrderCodepointArgument } from './setting-arguments.js'
import * as settings from './settings.js'
import type { DefaultCollation, Settings } from './settings.js'
import { databaseCollation } from './text-arguments.js'

type SettingName = Exclude<keyof Settings, 'strict'>
type SettingOf<Name extends SettingName> = NonNullable<Settings[Name]>

/** A setting neither the application nor the server gives, and why. */
export type SettingGap = { readonly setting: SettingName; readonly reason: string }
/** A setting the application gives another value than the server has. */
export type SettingContradiction = {
  readonly setting: SettingName
  readonly given: string
  readonly server: string
}

/**
 * Why settings do not hold for a server: those given that contradict it, and, where the settings
 * are strict, those that stay empty.
 */
export class ConnectionSettingsError extends Error {
  readonly kind = 'settings'
  readonly contradictions: readonly SettingContradiction[]
  readonly gaps: readonly SettingGap[]
  constructor(contradictions: readonly SettingContradiction[], gaps: readonly SettingGap[]) {
    super(
      `pgsid: the settings do not hold for the server: ${[
        ...contradictions.map(
          ({ setting, given, server }) =>
            `${setting} is given as "${given}" and the server has "${server}"`,
        ),
        ...gaps.map(({ setting, reason }) => `${setting} is not known: ${reason}`),
      ].join('; ')}`,
    )
    this.name = 'ConnectionSettingsError'
    this.contradictions = contradictions
    this.gaps = gaps
  }
}

export type ConnectionError = ConnectionSettingsError | SqlError | DriverError

type KnownConnection = {
  readonly settings: Settings
  readonly gaps: readonly SettingGap[]
  readonly serverVersion: number | undefined
}

const made = Symbol('pgsid.connection')

/**
 * What generated queries run through: a driver's connection, with the settings of its server and
 * session, which their checks and decoders read.
 */
export class Connection implements Queryable {
  /** The settings the application gave and the server filled in; one that is a gap is absent. */
  readonly settings: Settings
  /** The settings that are absent, and why. */
  readonly gaps: readonly SettingGap[]
  /**
   * The server's version, as the number its `server_version_num` is, such as 180006, or undefined
   * where the server does not report one. No version is refused.
   */
  readonly serverVersion: number | undefined
  readonly #db: Queryable
  /** Called by `connect` alone. */
  constructor(key: typeof made, db: Queryable, known: KnownConnection) {
    if (key !== made) throw new TypeError('pgsid: a Connection is made by connect')
    this.#db = db
    this.settings = known.settings
    this.gaps = known.gaps
    this.serverVersion = known.serverVersion
  }
  queryText(...query: Parameters<Queryable['queryText']>): ReturnType<Queryable['queryText']> {
    return this.#db.queryText(...query)
  }
  /** The database's default collation, whose parts that are gaps are null. */
  get defaultCollation(): Collation {
    return databaseCollation(this.settings)
  }
  /**
   * The same settings over another connection whose session has them, such as a transaction or
   * another connection of the same pool. Nothing is sent.
   */
  with(db: Queryable): Connection {
    return new Connection(made, db, this)
  }
}

/**
 * Asks the server for its settings, in one query, and gives the connection generated queries
 * take. A setting given is compared with the server's, and holds where the server does not report
 * it; one left out is filled in. One that contradicts the server fails, and so does one that stays
 * empty where the settings are strict; otherwise the connection's `gaps` say which do and why.
 */
export async function connect(
  db: Queryable,
  given: Settings = {},
): Promise<Result<Connection, ConnectionError>> {
  const answer = await queryResult(db, connectionSettingsQuery, [])
  if (!answer.ok) return answer
  const row = answer.value.rows[0]
  if (answer.value.rows.length !== 1 || row?.length !== settingNames.length)
    throw new Error('The server did not answer the settings query with one row of its columns')
  const read = connectionSettings(row, given)
  return read.ok ? { ok: true, value: new Connection(made, db, read.value) } : read
}

type Reader<Name extends SettingName> = {
  // The setting of the text the server's answer has for it, or nothing where it is no value the
  // setting can have.
  readonly read: (text: string) => SettingOf<Name> | undefined
  // The text the server's answer has where the server has the setting, which is the answer given
  // where that says nothing of the setting.
  readonly text: (setting: SettingOf<Name>, server: string) => string
}

const reader = <Value>(
  make: (text: string) => settings.SettingResult<Value>,
  text: (setting: Value) => string = String,
) => ({
  read: (value: string) => {
    const result = make(value)
    return result.ok ? result.value : undefined
  },
  text,
})
const integer = <Name extends string>(make: settings.SettingConstructor<Name, number, number>) =>
  reader((text) => make(/^-?[0-9]+$/u.test(text) ? Number(text) : NaN))
const toggle = <Name extends string>(make: settings.SettingConstructor<Name, boolean, boolean>) =>
  reader(
    (text) => make((text === 'on' ? true : text === 'off' ? false : undefined) as boolean),
    ({ value }) => (value ? 'on' : 'off'),
  )

// Each setting, in the order of the query's columns.
const readers: { readonly [Name in SettingName]: Reader<Name> } = {
  serverEncoding: reader(settings.serverEncoding),
  clientEncoding: reader(settings.clientEncoding),
  defaultCtype: reader(settings.defaultCtype),
  // The server's answer is the name of the library, with its version where that is told, which one
  // whose version is not held is without. It says nothing of a captured profile.
  regexCharacterProfile: {
    read: (text) => {
      const { read } = reader(settings.regexCharacterProfile)
      return read(text) ?? read(text.split(' ')[0]!)
    },
    text: ({ value }, server) => {
      if (typeof value !== 'string') return server
      const [own, answered] = [value.split(' '), server.split(' ')]
      return own[0] === answered[0] && (own.length === 1 || answered.length === 1) ? server : value
    },
  },
  defaultCollation: reader(settings.defaultCollation),
  nativeByteOrder: reader(settings.nativeByteOrder),
  maxIdentifierBytes: integer(settings.maxIdentifierBytes),
  trigonometry: reader(settings.trigonometry),
  mathLibrary: reader(settings.mathLibrary),
  identifierInput: reader(
    (text) => {
      const parts = /^binaryPrefix (on|off), bareHexPrefix (on|off), longBits (64|32)$/u.exec(text)
      return settings.identifierInput({
        binaryPrefix: parts?.[1] === 'on',
        bareHexPrefix: parts?.[2] === 'on',
        longBits: Number(parts?.[3]),
      })
    },
    ({ value }) =>
      `binaryPrefix ${value.binaryPrefix ? 'on' : 'off'}, bareHexPrefix ${value.bareHexPrefix ? 'on' : 'off'}, longBits ${value.longBits}`,
  ),
  arrayNulls: toggle(settings.arrayNulls),
  quoteAllIdentifiers: toggle(settings.quoteAllIdentifiers),
  byteaOutput: reader(settings.byteaOutput),
  timeZoneAbbreviations: reader(settings.timeZoneAbbreviations),
  timeZone: reader(settings.timeZone),
  intervalStyle: reader(settings.intervalStyle),
  dateStyle: reader(
    (text) => {
      const [format, order, ...rest] = text.split(', ')
      return settings.dateStyle({ format: format!, order: rest.length ? '' : (order ?? '') })
    },
    ({ value }) => `${value.format}, ${value.order}`,
  ),
  xmlOption: reader(settings.xmlOption),
  xmlBinary: reader(settings.xmlBinary),
  timeLocale: reader(settings.timeLocale),
  moneyLocale: reader(settings.moneyLocale),
  numericLocale: reader(settings.numericLocale),
  moneyFractionDigits: integer(settings.moneyFractionDigits),
  extraFloatDigits: integer(settings.extraFloatDigits),
  xpathRecursionLimit: integer(settings.xpathRecursionLimit),
  // The server's answer has none.
  xpathPowerOfTenBits: { read: () => undefined, text: () => 'given' },
  serverVersion: integer(settings.serverVersion),
}
const settingNames = Object.keys(readers) as readonly SettingName[]

/** What the settings query's row and the settings given come to. */
export function connectionSettings(
  row: readonly (string | null)[],
  given: Settings,
): Result<KnownConnection, ConnectionSettingsError> {
  const known: { -readonly [Name in SettingName]?: SettingOf<Name> } = {}
  const gaps: SettingGap[] = []
  const contradictions: SettingContradiction[] = []
  const take = <Name extends SettingName>(setting: Name, server: string | null): void => {
    const { read, text } = readers[setting] as Reader<Name>
    const own = given[setting] as SettingOf<Name> | undefined
    if (own !== undefined) {
      if (own?.name !== setting)
        throw new TypeError(`pgsid: the settings' ${setting} must be that setting's value`)
      const stated = server === null ? null : text(own, server)
      if (stated !== null && stated !== server)
        contradictions.push({ setting, given: stated, server: server! })
      known[setting] = own
      return
    }
    const filled = server === null ? undefined : read(server)
    // An order that no setting before this one tells is one not implemented here.
    const implemented =
      setting !== 'defaultCollation' ||
      defaultOrderCodepointArgument({ ...known, defaultCollation: filled as DefaultCollation })
    if (filled !== undefined && implemented) known[setting] = filled
    // C asks the library nothing, and neither does a locale of the builtin provider.
    else if (
      setting === 'regexCharacterProfile' &&
      /^C$| \(builtin\)$/.test(known.defaultCtype?.value ?? '')
    )
      return
    else
      gaps.push({
        setting,
        reason:
          server === null
            ? 'the server does not report it'
            : `the server has "${server}", which pgsid does not implement`,
      })
  }
  settingNames.forEach((setting, index) => take(setting, row[index] ?? null))
  const serverVersion = readers.serverVersion.read(row.at(-1) ?? '')?.value
  return contradictions.length || (given.strict === true && gaps.length)
    ? {
        ok: false,
        error: new ConnectionSettingsError(contradictions, given.strict === true ? gaps : []),
      }
    : {
        ok: true,
        value: { settings: Object.freeze(known), gaps: Object.freeze(gaps), serverVersion },
      }
}
