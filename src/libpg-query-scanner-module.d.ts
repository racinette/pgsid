// The Emscripten module under libpg-query's scanner, as its package's wrapper calls it.
declare module 'libpg-query-scanner/wasm/libpg-query.js' {
  interface ScannerModule {
    lengthBytesUTF8(text: string): number
    stringToUTF8(text: string, pointer: number, length: number): void
    UTF8ToString(pointer: number): string
    _malloc(length: number): number
    _free(pointer: number): void
    _wasm_scan(input: number): number
    _wasm_parse_plpgsql(input: number): number
    _wasm_free_string(pointer: number): void
  }
  const createScannerModule: () => Promise<ScannerModule>
  export default createScannerModule
}
