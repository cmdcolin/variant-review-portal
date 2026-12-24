import fs from 'node:fs'
import { pipeline } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import zlib from 'node:zlib'

// bgzip is gzip: the magic bytes decide, not the extension
const isGzip = head => head[0] === 0x1f && head[1] === 0x8b

// node reads no file past 2 GiB whole, and holds no string past 512 MB
const TOO_LARGE = new Set(['ERR_FS_FILE_TOO_LARGE', 'ERR_STRING_TOO_LONG'])

export function readVcfText(file) {
  try {
    const buf = fs.readFileSync(file)
    return (isGzip(buf) ? zlib.gunzipSync(buf) : buf).toString('utf8')
  } catch (/** @type {any} */ error) {
    if (TOO_LARGE.has(error.code)) {
      throw new Error(
        `${file} is too large to review whole: cut it down to the records to review first, with bcftools view or variant-review-trio-sites`,
        { cause: error },
      )
    }
    throw `${error.code}`.startsWith('Z_')
      ? new Error(`${file}: ${error.message}`, { cause: error })
      : error
  }
}

const CHUNK = 1 << 20

const linesOf = text => text.split(/\r?\n/)

/** The bytes of a file, unpacked where they are gzip. */
async function* unpacked(file) {
  // read in order from the start, as `--vcf <(bcftools view …)` needs
  const chunks = fs.createReadStream(file, { highWaterMark: CHUNK }).iterator()
  let head = Buffer.alloc(0)
  let next = await chunks.next()
  while (!next.done) {
    head = Buffer.concat([head, next.value])
    if (head.length > 1) {
      break
    }
    next = await chunks.next()
  }
  async function* whole() {
    yield head
    yield* chunks
  }
  if (!isGzip(head)) {
    yield* whole()
    return
  }
  const gunzip = zlib.createGunzip({ chunkSize: CHUNK })
  // an error on either side reaches whoever reads `gunzip`
  pipeline(whole(), gunzip, () => {})
  try {
    yield* gunzip
  } catch (/** @type {any} */ error) {
    throw new Error(`${file}: ${error.message}`, { cause: error })
  }
}

/**
 * The lines of a file, plain or gzipped, a batch per chunk read, for a VCF
 * longer than one string can be.
 */
export async function* lineBatches(file) {
  const decoder = new StringDecoder('utf8')
  let rest = ''
  for await (const chunk of unpacked(file)) {
    const lines = linesOf(rest + decoder.write(chunk))
    rest = lines.pop() ?? ''
    yield lines
  }
  yield linesOf(rest + decoder.end())
}
