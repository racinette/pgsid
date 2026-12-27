export const description =
  "the package's manifest: its scripts are the commands every document here names"

// A script that names a moved suite runs without it, and says nothing.
export async function lint({ read, files, emit }) {
  const { scripts } = JSON.parse(await read())
  for (const [name, command] of Object.entries(scripts))
    for (const [path] of command.matchAll(
      /(?<![\w./-])(tests|scripts|tools|crates|src)\/[\w./*-]+/g,
    ))
      if (/\.(ts|mjs|sh)$/.test(path) && (await files(path)).length === 0)
        emit({ code: 'missing_script_file', message: `${name} names ${path}, which is not here` })
}
