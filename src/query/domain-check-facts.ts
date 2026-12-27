import type { Node } from 'libpg-query'
import { splitQualifiedName } from '../catalog/qualified-name.js'
import { qualifiedTypeNameTree } from '../catalog/type-lookup.js'
import type { CatalogSnapshot, DomainInfo } from '../catalog/types.js'
import { parseSync } from '../sql-parser.js'

/** What a domain's values meet, by its validated CHECKs and those of the domains it is over. */
export interface DomainCheckFacts {
  /** The checks that read VALUE under a collation by which unequal texts are unequal values, or read no text. */
  readonly checks: readonly Node[]
  readonly baseTypeName: string
  readonly baseTypeMod: number | null
  /** The labels of the enum beneath every domain, or null. */
  readonly labels: readonly string[] | null
  /** Whether unequal texts are unequal values of VALUE in those checks. */
  readonly distinctText: boolean
  /** Whether unequal texts are unequal values of the domain, under the collation it declares. */
  readonly distinctColumnText: boolean
  readonly notNull: boolean
}

const textOids = new Set([25, 1043])

/** The expression of a domain's CHECK as the server prints its definition, and whether stored values meet it. */
export function parsedDomainCheck(
  definition: string,
): { readonly expression: Node; readonly validated: boolean } | null {
  const parsed = qualifiedTypeNameTree(
    parseSync(`ALTER DOMAIN _pgsid_dom ADD CONSTRAINT _pgsid_c ${definition}`),
    () => 'pg_catalog',
  )
  const { Constraint: constraint } =
    (
      (parsed.stmts?.[0]?.stmt as Record<string, unknown> | undefined)?.['AlterDomainStmt'] as
        | {
            def?: {
              Constraint?: { contype?: string; raw_expr?: Node; skip_validation?: boolean }
            }
          }
        | undefined
    )?.def ?? {}
  return constraint?.contype === 'CONSTR_CHECK' && constraint.raw_expr
    ? { expression: constraint.raw_expr, validated: !constraint.skip_validation }
    : null
}

const known = new WeakMap<CatalogSnapshot, ReadonlyMap<number, DomainCheckFacts>>()

/** The facts of each domain of a catalog, by its OID. */
export function domainCheckFacts(catalog: CatalogSnapshot): ReadonlyMap<number, DomainCheckFacts> {
  let facts = known.get(catalog)
  if (facts) return facts
  const byOid = new Map(catalog.domains.map((domain) => [domain.oid, domain]))
  const labels = new Map(catalog.enums.map((item) => [`${item.schema}\0${item.name}`, item.values]))
  // Each domain's own validated checks, parsed once.
  const own = new Map(
    catalog.domains.map((domain) => [
      domain,
      domain.checks.flatMap(({ definition }) => {
        const check = parsedDomainCheck(definition)
        return check?.validated ? [check.expression] : []
      }),
    ]),
  )
  facts = new Map(
    catalog.domains.map((domain) => {
      const chain: DomainInfo[] = []
      for (
        let layer: DomainInfo | undefined = domain;
        layer && !chain.includes(layer);
        layer = byOid.get(layer.baseTypeOid)
      )
        chain.push(layer)
      const last = chain.at(-1)!
      const base = splitQualifiedName(last.baseTypeName)
      const text = textOids.has(last.baseTypeOid)
      // VALUE has the collation of the type a domain is over, whatever the domain declares.
      const read = chain.filter(
        (layer) => !text || (layer.valueCollation ?? layer).collationDeterministic === true,
      )
      return [
        domain.oid,
        {
          checks: read.flatMap((layer) => own.get(layer) ?? []),
          baseTypeName: last.baseTypeName,
          baseTypeMod: last.baseTypeMod ?? null,
          labels: labels.get(`${base.schema}\0${base.name}`) ?? null,
          distinctText: text,
          distinctColumnText: text && domain.collationDeterministic === true,
          notNull: chain.some((layer) => layer.notNull),
        },
      ] as const
    }),
  )
  known.set(catalog, facts)
  return facts
}
