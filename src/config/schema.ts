import { posix } from 'node:path'
import { z } from 'zod'
import { extensionNameProblem } from '../extensions/extension-name.js'
import { isPortableGoSchemaDirectory } from '../codegen/go/names.js' // espalier-debt: import_against_direction (the config refuses a directory name Go output cannot use; the test of the name needs nothing of the target)

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number().finite(),
    z.string(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
)

export const jsonSchemaDocumentSchema = z.union([
  z.boolean(),
  z.record(z.string(), jsonValueSchema),
])

// A directory a target writes under, relative to the config file's. One that is or holds the
// project directory would make every input an output.
export const outputPathSchema = z
  .string()
  .refine(
    (path) => !/^(?:\.\.?(?:\/|$))*$/u.test(posix.normalize(path.replaceAll('\\', '/'))),
    'An output path cannot be empty, the project directory or a directory holding it',
  )

export const materializedViewNullabilityModeSchema = z.enum(['definition', 'conservative'])

export const materializedViewsNullabilitySchema = z
  .object({
    default: materializedViewNullabilityModeSchema.default('definition'),
  })
  .strict()
  .default({})

export const nullabilityAnalysisSchema = z
  .object({
    materializedViews: materializedViewsNullabilitySchema,
  })
  .strict()
  .default({})

export const analysisSchema = z
  .object({
    nullability: nullabilityAnalysisSchema,
  })
  .strict()
  .default({})

export const typescriptJsonSchemasSchema = z
  .object({
    types: outputPathSchema.optional(),
    runtime: z
      .union([
        outputPathSchema,
        z.object({ outDir: outputPathSchema, validate: z.boolean().default(true) }).strict(),
      ])
      .transform((runtime) =>
        typeof runtime === 'string' ? { outDir: runtime, validate: true } : runtime,
      )
      .optional(),
  })
  .strict()
  .default({})

export const typescriptSchemaCodegenSchema = z
  .object({
    outDir: outputPathSchema,
    // zod v4 schemas of each table's select, insert and update shapes, beside its CHECK validators.
    zod: z.boolean().default(false),
  })
  .strict()

export const queryOutEntrySchema = z.union([
  outputPathSchema,
  z
    .object({
      types: outputPathSchema,
      runtime: outputPathSchema.optional(),
    })
    .strict(),
])

export const queriesCodegenSchema = z
  .object({
    out: z.record(z.string(), queryOutEntrySchema).default({}),
    // zod v4 schemas of each query's parameters and rows, in its runtime module.
    zod: z.boolean().default(false),
  })
  .strict()
  .default({})

// Expression functions run in the generated code, so a route always names its runtime module.
export const typescriptExpressionsCodegenSchema = z
  .object({
    out: z
      .record(z.string(), z.object({ types: outputPathSchema, runtime: outputPathSchema }).strict())
      .default({}),
  })
  .strict()
  .default({})

export const typescriptCodegenSchema = z
  .object({
    jsonSchemas: typescriptJsonSchemasSchema,
    schema: typescriptSchemaCodegenSchema.optional(),
    queries: queriesCodegenSchema,
    expressions: typescriptExpressionsCodegenSchema,
  })
  .strict()
  .default({})

const goOutRoutesSchema = z
  .record(
    z.string(),
    z.union([
      outputPathSchema,
      z.object({ outDir: outputPathSchema, importPath: z.string().min(1).optional() }).strict(),
    ]),
  )
  .default({})

export const goQueriesCodegenSchema = z
  .object({
    out: goOutRoutesSchema,
  })
  .strict()
  .default({})

export const goExpressionsCodegenSchema = z.object({ out: goOutRoutesSchema }).strict().default({})

export const goCodegenSchema = z
  .object({
    jsonSchemas: z
      .object({
        runtime: z
          .object({ validate: z.boolean().default(true) })
          .strict()
          .optional(),
      })
      .strict()
      .default({}),
    schema: z
      .object({
        outDir: outputPathSchema,
        importPath: z.string().min(1).optional(),
        names: z
          .record(
            z.string(),
            z
              .string()
              .refine(
                isPortableGoSchemaDirectory,
                'Go schema directory must be a portable lowercase ASCII path segment',
              ),
          )
          .default({}),
      })
      .strict()
      .optional(),
    queries: goQueriesCodegenSchema,
    expressions: goExpressionsCodegenSchema,
  })
  .strict()
  .default({})

// Rust is generated as a module tree the crate mounts where it likes: a module per schema and the
// values module beside them. Query modules name the tree by its path in the crate.
export const rustCodegenSchema = z
  .object({
    schema: z
      .object({
        outDir: outputPathSchema,
        module: z
          .string()
          .regex(
            /^crate(?:::[A-Za-z_][A-Za-z0-9_]*)*$/u,
            'Rust schema module must be a path from crate',
          )
          .optional(),
        names: z
          .record(
            z.string(),
            z
              .string()
              .regex(
                /^[a-z_][a-z0-9_]*$/u,
                'Rust schema module names must be lowercase identifiers',
              )
              .refine(
                (name) => !['self', 'super', 'crate', '_'].includes(name),
                'Rust schema module names cannot be self, super, crate or _',
              ),
          )
          .default({}),
      })
      .strict()
      .optional(),
    queries: z
      .object({
        out: z.record(z.string(), outputPathSchema).default({}),
      })
      .strict()
      .default({}),
    // Expression files routed to Rust module files, as queries are.
    expressions: z
      .object({ out: z.record(z.string(), outputPathSchema).default({}) })
      .strict()
      .default({}),
  })
  .strict()
  .default({})

export const codegenSchema = z
  .object({
    typescript: typescriptCodegenSchema.optional(),
    go: goCodegenSchema.optional(),
    rust: rustCodegenSchema.optional(),
  })
  .strict()

export const sqlSchema = z
  .object({
    paths: z.array(z.string()).default([]),
    // Files of expressions the generated code evaluates, never sent to the database.
    expressions: z.array(z.string()).default([]),
    searchPath: z.array(z.string()).default(['public']),
    analysis: analysisSchema,
    codegen: codegenSchema.optional(),
  })
  .strict()

const migrationDirectorySchema = z.string().min(1)

// Each source names the tool that runs its files, since the tool decides which files are
// migrations, their order, and which part of each one sets the schema up.
export const migrationSourceSchema = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('sql'), paths: z.array(z.string().min(1)).min(1) }).strict(),
  z.object({ tool: z.literal('golang-migrate'), dir: migrationDirectorySchema }).strict(),
  z.object({ tool: z.literal('goose'), dir: migrationDirectorySchema }).strict(),
  z
    .object({
      tool: z.literal('dbmate'),
      dir: z
        .union([migrationDirectorySchema, z.array(migrationDirectorySchema).min(1)])
        .transform((dir) => (Array.isArray(dir) ? dir : [dir])),
    })
    .strict(),
  z.object({ tool: z.literal('sql-migrate'), dir: migrationDirectorySchema }).strict(),
  z.object({ tool: z.literal('tern'), dir: migrationDirectorySchema }).strict(),
])

export type MigrationSource = z.infer<typeof migrationSourceSchema>

// The files that tell of what the analysis cannot see for itself.
const stubsSchema = z
  .object({
    extensions: z
      .record(
        z.string().superRefine((name, context) => {
          const message = extensionNameProblem(name)
          if (message !== null) context.addIssue({ code: z.ZodIssueCode.custom, message })
        }),
        z.string().min(1),
      )
      .default({}),
    // Declarations of what the migrations do not hold.
    schema: z.array(z.string().min(1)).default([]),
  })
  .strict()

export const configSchema = z
  .object({
    migrations: z.array(migrationSourceSchema).min(1),
    stubs: stubsSchema.default({}),
    // The files of JSON Schemas, each named by its file's name.
    jsonSchemas: z.array(z.string().min(1)).default([]),
    sql: sqlSchema.default({}),
  })
  .strict()
  .superRefine((config, context) => {
    const typescript = config.sql.codegen?.typescript
    if (
      typescript?.queries.zod &&
      !Object.values(typescript.queries.out).some(
        (output) => typeof output === 'object' && output.runtime !== undefined,
      )
    )
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Query zod schemas go in runtime modules, and no queries.out route has a runtime',
        path: ['sql', 'codegen', 'typescript', 'queries', 'zod'],
      })
  })

export type Config = z.infer<typeof configSchema>
export type JsonSchemaDocument = z.infer<typeof jsonSchemaDocumentSchema>
export type MaterializedViewNullabilityMode = z.infer<typeof materializedViewNullabilityModeSchema>
export type MaterializedViewsNullabilityConfig = z.infer<typeof materializedViewsNullabilitySchema>
export type NullabilityAnalysisConfig = z.infer<typeof nullabilityAnalysisSchema>
export type AnalysisConfig = z.infer<typeof analysisSchema>
export type TypescriptJsonSchemasConfig = z.infer<typeof typescriptJsonSchemasSchema>
export type TypescriptCodegenConfig = z.infer<typeof typescriptCodegenSchema>
export type GoCodegenConfig = z.infer<typeof goCodegenSchema>
export type CodegenConfig = z.infer<typeof codegenSchema>
export type SqlConfig = z.infer<typeof sqlSchema>
export type QueryOutEntry = z.infer<typeof queryOutEntrySchema>
