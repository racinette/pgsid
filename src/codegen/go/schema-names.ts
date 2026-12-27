import type { CatalogSnapshot, DomainInfo, EnumInfo } from '../../catalog/types.js'
import type { Config } from '../../config/schema.js'
import { domainSet, type LiteralSet, type SetColumn } from '../shared/literal-sets.js'
import { declaredExternalTypes } from '../shared/external-types.js'
import { goCompositeOperations, type GoCompositeNames } from './composite-types.js'
import {
  goColumnSetNames,
  goDomainNames,
  type GoColumnSetNames,
  type GoDomainNames,
} from './domain-types.js'
import { goEnumNames, type GoEnumNames } from './enum-types.js'
import { assertUniqueGoNames, byQualifiedName, goName } from './names.js'
import { goRangeFunctions } from './range-types.js'
import {
  goDomainIsMapped,
  goProjectRanges,
  goRangeNames,
  goSchemaCompositeNames,
} from './type-mapping.js'

/** The names the package of a schema declares for the types of the schema and what belongs to them. */
export interface GoSchemaNames {
  readonly enums: ReadonlyMap<EnumInfo, GoEnumNames>
  readonly domains: ReadonlyMap<DomainInfo, GoDomainNames>
  readonly columns: ReadonlyMap<SetColumn, GoColumnSetNames>
}

/** The list of values a domain has in Go, where one over a type the configuration maps has none. */
export const goDomainSet = (
  domain: DomainInfo,
  config: Config,
  catalog: CatalogSnapshot,
): LiteralSet | null =>
  goDomainIsMapped(domain, config, catalog) ? null : domainSet(domain, catalog)

/** The functions the composite types of a package declare beside their types. */
export const goCompositeFunctions = (composites: Iterable<GoCompositeNames>): string[] =>
  [...composites].flatMap(({ of }) => goCompositeOperations.map(of))

/** The relations that have a type in the package of their schema. */
export const goSchemaRelations = (catalog: CatalogSnapshot): { schema: string; name: string }[] => [
  ...catalog.tables.filter((item) => item.relkind !== 'S'),
  ...catalog.views,
  ...catalog.materializedViews,
]

export function goSchemaNames(
  scope: string,
  catalog: CatalogSnapshot,
  config: Config,
  columns: readonly SetColumn[],
): GoSchemaNames {
  const within = (item: { schema: string }) => item.schema === scope
  const ranges = goProjectRanges(catalog)
    .map((range) => ({ ...goRangeNames(range, config, catalog), type: range }))
    .sort((left, right) => byQualifiedName(left.type, right.type))
    .filter(within)
  const sourced = (kind: string, items: readonly { schema: string; name: string }[]) =>
    items.filter(within).map((item) => ({
      source: `${kind} ${item.schema}.${item.name}`,
      generated: goName(item.name),
    }))
  const named = [
    ...sourced('enum', catalog.enums),
    ...sourced('type', declaredExternalTypes(catalog)),
    ...sourced('domain', catalog.domains),
    ...sourced('composite', catalog.compositeTypes),
    ...ranges.flatMap(({ range, multirange, type }) => [
      { source: `range type ${type.schema}.${type.name}`, generated: goName(range) },
      {
        source: `multirange type ${type.multirangeSchema}.${type.multirangeName}`,
        generated: goName(multirange),
      },
    ]),
    ...sourced('relation', goSchemaRelations(catalog)),
  ]
  assertUniqueGoNames(named, 'generated Go type')
  const taken = [
    ...named.map(({ generated }) => generated),
    ...[...goSchemaCompositeNames(catalog, config)].flatMap(([{ schema }, names]) =>
      schema === scope ? [names.type, ...goCompositeFunctions([names])] : [],
    ),
  ]
  const enums = goEnumNames(catalog.enums.filter(within), taken)
  const beside = [
    ...taken,
    ...[...enums.values()].flatMap(({ labels, parse, mustParse }) => [...labels, parse, mustParse]),
    ...ranges.flatMap(({ range, multirange }) => [
      ...goRangeFunctions(goName(range)),
      ...goRangeFunctions(goName(multirange)),
    ]),
  ]
  const domains = goDomainNames(catalog.domains.filter(within), beside, (domain) =>
    goDomainSet(domain, config, catalog),
  )
  return {
    enums,
    domains,
    columns: goColumnSetNames(columns.filter(within), [
      ...beside,
      ...[...domains.values()].flatMap((names) => [
        names.type,
        names.new,
        names.mustNew,
        ...names.members.values(),
      ]),
    ]),
  }
}
