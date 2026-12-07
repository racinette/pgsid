// What the configuration or a query's declarations ask for that generated code cannot have, such
// as array dimensions on a value that is no array, or schema packages that would import each
// other. A generator reports it as a diagnostic; any other error it meets is a defect.
export class InvalidTypeMappingError extends Error {}
