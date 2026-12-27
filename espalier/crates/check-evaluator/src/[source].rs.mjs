export const description = 'runtime semantics of the transpiled `checkruntime` module'
export const guidance =
  'The manifest lists the file under the module the crate root includes it in.'

export async function lint({ path, read, emit }) {
  const listed = path.slice('crates/'.length)
  const manifest = JSON.parse(await read('crates/check-sources.json'))
  if (!manifest.modules.some((module) => module.files.includes(listed)))
    emit({ code: 'unlisted_source', message: `the manifest lists no module holding ${path}` })
}
