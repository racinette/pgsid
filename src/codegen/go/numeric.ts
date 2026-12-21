// The CHECK evaluator's callables the Go numeric value calls: its arithmetic, order and input.
export const goNumericRoots = [
  'pg_catalog.NumericAddO3d7',
  'pg_catalog.NumericSubYs09',
  'pg_catalog.NumericMulBj4l',
  'pg_catalog.NumericDivPnzm',
  'pg_catalog.NumericMod8ywz',
  'pg_catalog.NumericUminusWcmy',
  'pg_catalog.NumericAbs6g5e',
  'pg_catalog.RoundOtcq',
  'pg_catalog.TruncHay3',
  'pg_catalog.NumericCmp6h4s',
  'pg_catalog.NumericEqFw7r',
  'pg_catalog.Sign2rsu',
  'pg_catalog.ScalarNumericFromText',
  'checkruntime.MakeNumericValue',
  'checkruntime.NumericText',
  'checkruntime.MakeTextValue',
  'checkruntime.MakeInt4Value',
  'checkruntime.SqlErrorMessage',
] as const

// The import path the evaluator files are translated under, replaced by the package's own.
export const goNumericPlaceholder = 'pgsid.invalid/numeric'
