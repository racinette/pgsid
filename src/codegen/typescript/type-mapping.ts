import ts from 'typescript'
import type { Config, JsonSchemaDocument, TypeImport } from '../../config/schema.js'
import type { CatalogSnapshot, ColumnInfo, DomainInfo, EnumInfo } from '../../catalog/types.js'
import { factory, intersectionType, parseType, propertyName, unionType } from './ast.js'
import { typescriptTypeFromJsonSchema } from './json-schema.js'
import type { TypescriptJsonSchemaTypes } from './json-schema-types.js'
import { arrayDimensionsMapping, assertArrayDimensions } from '../shared/array-dimensions.js'
import { catalogComposite, type CatalogComposite } from '../shared/catalog-composites.js'
import {
  typescriptCodec,
  typescriptCodecType,
  typescriptJsonClass,
  typescriptJsonContainer,
  typescriptRangeClass,
} from './sql/codecs.js'
import { declaredEnumType, type DeclaredEnums, type LabelsType } from './enum-types.js'
import { printedTypeName, rangeSupport } from '../shared/range-support.js'
import { splitQualifiedName } from '../../catalog/qualified-name.js'
import type { TypescriptNativeKind } from './paths.js'

export interface TypescriptTypeContext {
  // Where no schema's module declares the types, a domain is written out and an enum is declared by the module that
  // names it, which collects them here.
  inlineNative?: DeclaredEnums
  nativeModuleSpecifier?: (schema: string, kind: TypescriptNativeKind) => string
  jsonSchemaReference?: (name: string) => ts.TypeNode
  jsonSchemaTypes?: ReadonlyMap<string, TypescriptJsonSchemaTypes>
}

export const importedTypescriptType = (module: string, name: string): ts.TypeNode =>
  factory.createImportTypeNode(
    factory.createLiteralTypeNode(factory.createStringLiteral(module)),
    undefined,
    factory.createIdentifier(name),
    undefined,
    false,
  )

export interface ResolvedTypescriptType {
  type: ts.TypeNode
  imports: TypeImport[]
  reference?: { kind: 'domain' | 'enum'; schema: string; name: string }
  // The type as that of an enum's labels, which those of a domain over an enum are too.
  labels?: LabelsType
}

export function resolveTypescriptColumnType(
  schema: string,
  relation: string,
  column: ColumnInfo,
  catalog: CatalogSnapshot,
  config: Config,
  schemas: Readonly<Record<string, JsonSchemaDocument>>,
  context?: TypescriptTypeContext,
): ResolvedTypescriptType {
  const mapping =
    config.sql.codegen?.typescript?.mappings.column[`${schema}.${relation}.${column.name}`]
  if (mapping) {
    const arrayMapping = arrayDimensionsMapping(mapping)
    if (arrayMapping) {
      assertArrayDimensions(column.typeName, `${schema}.${relation}.${column.name}`)
      return resolveTypescriptPgType(
        column.typeName,
        config,
        catalog,
        column.typeOid,
        context,
        arrayMapping.dimensions,
      )
    }
    if ('jsonSchema' in mapping) {
      const type =
        context?.jsonSchemaReference?.(typeName(mapping.jsonSchema)) ??
        typescriptTypeFromJsonSchema(schemas[mapping.jsonSchema]!)
      // A json or jsonb column holds a document of its schema's type.
      const container = typescriptJsonClass(typescriptCodec(column.typeName, catalog))
      return { type: container ? typescriptJsonContainer(container, type) : type, imports: [] }
    }
  }
  return resolveTypescriptPgType(column.typeName, config, catalog, column.typeOid, context)
}

export function resolveTypescriptPgType(
  pgType: string,
  config: Config,
  catalog?: CatalogSnapshot,
  typeOid?: number,
  context?: TypescriptTypeContext,
  dimensions?: number | readonly number[],
): ResolvedTypescriptType {
  const array = pgType.endsWith('[]')
  const base = array ? pgType.slice(0, -2) : pgType
  const unmodified = base.replace(/\([^)]*\)$/u, '')
  // A name is read as the snapshot prints it: a type of the deployment qualified by its schema,
  // an unqualified one pg_catalog's, whatever a schema of the deployment holds of that name.
  const { schema, name } = splitQualifiedName(unmodified)
  const named = (item: { schema: string; name: string }) =>
    item.schema === schema && item.name === name
  const domain = catalog?.domains.find((item) => (!array && item.oid === typeOid) || named(item))
  const enumeration = catalog?.enums.find(named)
  const range = domain || enumeration ? null : rangeSupport(schema, name, catalog)
  if (range) {
    // The bounds of a type over a domain or an enum are values of that type.
    const { labels: _, ...bound } = resolveTypescriptPgType(
      range.subtype,
      config,
      catalog,
      undefined,
      context,
    )
    return arrayReference(
      {
        ...bound,
        type: factory.createTypeReferenceNode(
          factory.createQualifiedName(
            factory.createIdentifier('_PgsidPg'),
            typescriptRangeClass({ kind: range.kind, unchecked: range.unchecked !== null }),
          ),
          [
            bound.type,
            factory.createLiteralTypeNode(
              factory.createStringLiteral(printedTypeName(range.range)),
            ),
          ],
        ),
      },
      array,
      dimensions ?? 1,
    )
  }
  const composite = domain || enumeration ? undefined : catalogComposite(schema, name, catalog)
  if (composite)
    return arrayReference(
      {
        type: context?.nativeModuleSpecifier
          ? importedTypescriptType(
              context.nativeModuleSpecifier(composite.schema, composite.row ? 'row' : 'composite'),
              typeName(composite.name),
            )
          : typescriptCompositeType(composite, config, catalog!, context),
        imports: [],
      },
      array,
      dimensions ?? 1,
    )
  const native = domain
    ? domainReference(domain)
    : enumeration
      ? enumReference(enumeration)
      : undefined
  const resolved =
    native && catalog
      ? contextualReference(native, domain, enumeration, catalog, config, context)
      : { type: parseType(typescriptCodecType(typescriptCodec(unmodified, catalog))), imports: [] }
  return arrayReference(resolved, array, dimensions ?? 1)
}

/** The type of a composite's values, over the types of its fields: what its alias stands for. */
export const typescriptCompositeType = (
  composite: CatalogComposite,
  config: Config,
  catalog: CatalogSnapshot,
  context?: TypescriptTypeContext,
): ts.TypeNode =>
  factory.createTypeReferenceNode(
    factory.createQualifiedName(factory.createIdentifier('_PgsidPg'), 'Composite'),
    [
      factory.createTypeLiteralNode(
        composite.fields.map((field) =>
          factory.createPropertySignature(
            undefined,
            propertyName(field.name),
            undefined,
            resolveTypescriptPgType(field.type, config, catalog, undefined, context).type,
          ),
        ),
      ),
      factory.createLiteralTypeNode(factory.createStringLiteral(printedTypeName(composite))),
    ],
  )

const contextualReference = (
  native: ResolvedTypescriptType,
  domain: DomainInfo | undefined,
  enumeration: EnumInfo | undefined,
  catalog: CatalogSnapshot,
  config: Config,
  context?: TypescriptTypeContext,
): ResolvedTypescriptType => {
  // The labels of a type that its name stands for: an enum's have types of their own beneath it.
  const named = (resolved: ResolvedTypescriptType): ResolvedTypescriptType =>
    enumeration || typescriptCodec(printedTypeName(domain!), catalog).kind === 'enum'
      ? { ...resolved, labels: { type: resolved.type, members: !!enumeration } }
      : resolved
  if (context?.nativeModuleSpecifier && native.reference)
    return named({
      type: importedTypescriptType(
        context.nativeModuleSpecifier(native.reference.schema, native.reference.kind),
        typeName(native.reference.name),
      ),
      imports: [],
    })
  if (context?.inlineNative)
    return domain
      ? resolveTypescriptDomainBase(domain, catalog, config, context)
      : named({ type: declaredEnumType(enumeration!, context.inlineNative), imports: [] })
  return named(native)
}

export function resolveTypescriptDomainBase(
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  config: Config,
  context?: TypescriptTypeContext,
): ResolvedTypescriptType {
  const nestedDomain = catalog.domains.find((item) => item.oid === domain.baseTypeOid)
  // The base as the snapshot prints it: qualified for an enum of the deployment's.
  const printedBase = splitQualifiedName(domain.baseTypeName.replace(/\([^)]*\)$/u, ''))
  const enumeration = catalog.enums.find(
    (item) => item.schema === printedBase.schema && item.name === printedBase.name,
  )
  const keys = config.sql.codegen?.typescript?.brands ?? ['__brand']
  const base = nestedDomain
    ? keys.length === 0
      ? contextualReference(
          domainReference(nestedDomain),
          nestedDomain,
          undefined,
          catalog,
          config,
          context,
        )
      : domainRepresentation(nestedDomain, catalog, config, context)
    : enumeration
      ? contextualReference(
          enumReference(enumeration),
          undefined,
          enumeration,
          catalog,
          config,
          context,
        )
      : resolveTypescriptPgType(domain.baseTypeName, config, catalog, undefined, context)
  if (keys.length === 0) return base
  const brand = factory.createTypeLiteralNode(
    keys.map((key) =>
      factory.createPropertySignature(
        [factory.createModifier(ts.SyntaxKind.ReadonlyKeyword)],
        factory.createStringLiteral(key),
        undefined,
        factory.createLiteralTypeNode(
          factory.createStringLiteral(`${domain.schema}.${domain.name}`),
        ),
      ),
    ),
  )
  return {
    ...base,
    type: intersectionType([base.type, brand]),
    ...(base.labels ? { labels: { ...base.labels, brand } } : {}),
  }
}
// A child domain brands the underlying value: intersecting parent and child brand literals would make it uninhabitable.
const domainRepresentation = (
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  config: Config,
  context?: TypescriptTypeContext,
): ResolvedTypescriptType => {
  const nested = catalog.domains.find((item) => item.oid === domain.baseTypeOid)
  return nested
    ? domainRepresentation(nested, catalog, config, context)
    : resolveTypescriptPgType(domain.baseTypeName, config, catalog, domain.baseTypeOid, context)
}

const domainReference = (domain: DomainInfo): ResolvedTypescriptType => ({
  type: factory.createTypeReferenceNode(typeName(domain.name)),
  imports: [],
  reference: { kind: 'domain', schema: domain.schema, name: domain.name },
})

const enumReference = (enumeration: EnumInfo): ResolvedTypescriptType => ({
  type: factory.createTypeReferenceNode(typeName(enumeration.name)),
  imports: [],
  reference: { kind: 'enum', schema: enumeration.schema, name: enumeration.name },
})

const arrayReference = (
  { labels, ...resolved }: ResolvedTypescriptType,
  array: boolean,
  dimensions: number | readonly number[],
): ResolvedTypescriptType =>
  array
    ? {
        ...resolved,
        // A union of the class at each declared dimension count, which `dimensionCount` tells apart.
        type: unionType(
          [...new Set(typeof dimensions === 'number' ? [dimensions] : dimensions)]
            .sort((left, right) => left - right)
            .map((count) =>
              factory.createTypeReferenceNode(
                factory.createQualifiedName(factory.createIdentifier('_PgsidPg'), 'PgArray'),
                [resolved.type, factory.createLiteralTypeNode(factory.createNumericLiteral(count))],
              ),
            ),
        ),
      }
    : { ...resolved, ...(labels ? { labels } : {}) }

export const typeName = (name: string): string => {
  const words = name.split(/[^A-Za-z0-9]+/u).filter(Boolean)
  const result = words.map((word) => `${word[0]?.toUpperCase() ?? ''}${word.slice(1)}`).join('')
  return /^\d/u.test(result) ? `N${result}` : result || 'Unnamed'
}
