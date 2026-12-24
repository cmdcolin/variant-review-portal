#!/usr/bin/env node
// Turn the image directories `jb2export batch --manifest` wrote, and the VCF it
// read, into a static review portal.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

import {
  buildCards,
  describeKeys,
  CLASSES,
  liveLink,
  parseManifest,
  parseSupport,
  readVcf,
  SUPPORT,
  supportChoices,
} from '../lib/cards.mjs'
import { reportErrors } from '../lib/errors.mjs'
import { readVcfText } from '../lib/files.mjs'
import { renderPage } from '../lib/page.mjs'
import { QUESTION, readQuestion, VERDICTS } from '../lib/review.mjs'
import {
  parseTransmission,
  readTrio,
  TRIO_CLASSES,
  TRIO_QUESTION,
  TRIO_SUPPORT,
  trioVerdicts,
} from '../lib/trio.mjs'

reportErrors('variant-review-portal')

const HELP = `Usage: variant-review-portal --vcf <file> --images <tracks>=<dir> --support <keys> --out <dir>

Builds a static review page over a VCF of structural or small variants: one card
per record, the sample and its control in one image, what the VCF says about the
call, a verdict and a link that opens the same loci live.

Render the images first, every alignments track in one run:

  jb2export batch --sites calls.vcf.gz --config config.json --assembly hg38 \\
    --track tumor_reads --track normal_reads --outDir reads --manifest

  variant-review-portal --vcf calls.vcf.gz --images tumor,normal=reads \\
    --support TUMOR:AD,NORMAL:AD --out portal

Options:
  --vcf       the VCF (plain or bgzipped) the run read
  --images    <tracks>=<dir>: a jb2export batch --outDir holding manifest.tsv,
              and a name for each alignments track drawn in its images, comma
              separated, in track order. The first track is the sample under
              review and the rest are its controls. A bare <dir> is one track
              named after the directory. Repeat for images rendered apart: the
              first directory's rows are the cards
  --context   <dir>: a jb2export batch --outDir holding manifest.tsv, drawn
              zoomed out with a wide --flank, shown in a panel under each
              card's images. Its tracks are not counted. Repeatable
  --overview  <png>: one image over the whole genome, such as jb2export's
              copy number and B-allele frequency over every chromosome, in a
              panel above the queue
  --out       directory to write the portal to
  --title     page heading (default: the VCF's file name)
  --support   required but for a trio queue: the FORMAT keys the caller
              counts supporting reads under, the sample's first and its
              controls' after, to group the queue on: AD,NAD for nanomonsv, TUMOR:DV,NORMAL:DV for a
              two-sample Sniffles VCF. A key alone reads the first sample
              column. jb2export groups on the reads jb2export counted instead,
              for a VCF that counts none
  --question  <json>: the question each card asks and the answers a reviewer
              picks from, in place of "Is the call real?" with Real, Needs a
              look and Artifact:
                { "question": "Does the sample's evidence support the call?",
                  "answers": [
                    { "label": "Supports", "key": "s", "tone": "real" },
                    { "label": "Does not support", "key": "d",
                      "tone": "artifact" },
                    { "label": "De novo", "key": "v", "tone": "accent" } ] }
              An answer's "value", what the export writes, is its label unless
              given; its "key" is its place, 1 up, unless given; "tone" is
              real, unsure, artifact or accent; "title" is its tooltip
  --facet     an INFO key to print on every card and filter the queue on, such
              as CLNSIG or SUBCLONAL; repeat or separate with commas. FILTER is
              one already when the callset has more than one

  A trio queue, from variant-review-trio-sites (docs/trio-review.md):
  --pedigree      the pedigree that names the trio: a PLINK .fam or .ped, or
                  a table whose header names SampleID or IID. --images then
                  names each alignments track by its VCF sample, the child's
                  first, and the queue groups on the reads of the allele no
                  parent is called with, so --support is left out
  --child         the child whose trio to review, where the VCF holds several
  --transmission  a JSON list of { refName, sex, from } entries for sex
                  chromosomes and organelles, as the assembly's transmission
                  slot writes them; refName is the VCF's CHROM

  A link on every card, given both. It opens the view the image was drawn in,
  which the manifest's spec column holds:
  --jbrowse   URL of a JBrowse Web to open cards in
  --config    URL of the config the images were rendered from, as that JBrowse
              Web reaches it
`

/** @returns {never} */
function fail(message) {
  console.error(`variant-review-portal: ${message}`)
  process.exit(1)
}

const { values } = parseArgs({
  options: {
    vcf: { type: 'string' },
    images: { type: 'string', multiple: true },
    context: { type: 'string', multiple: true },
    overview: { type: 'string' },
    out: { type: 'string' },
    title: { type: 'string' },
    facet: { type: 'string', multiple: true },
    question: { type: 'string' },
    support: { type: 'string' },
    pedigree: { type: 'string' },
    child: { type: 'string' },
    transmission: { type: 'string' },
    jbrowse: { type: 'string' },
    config: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
})

if (values.help) {
  console.log(HELP)
  process.exit(0)
}
const { vcf, images, out } = values
if (!vcf || !images?.length || !out) {
  fail('needs --vcf, at least one --images and --out. See --help.')
}

function readManifest(dir) {
  const manifest = path.join(dir, 'manifest.tsv')
  if (!fs.existsSync(manifest)) {
    fail(`${manifest} not found: render ${dir} with jb2export batch --manifest`)
  }
  try {
    return parseManifest(fs.readFileSync(manifest, 'utf8'))
  } catch (/** @type {any} */ error) {
    throw new Error(`${dir}: ${error.message}`, { cause: error })
  }
}

const sets = images.map(arg => {
  const eq = arg.indexOf('=')
  const dir = eq === -1 ? arg : arg.slice(eq + 1)
  const labels = (
    eq === -1 ? path.basename(path.resolve(dir)) : arg.slice(0, eq)
  )
    .split(',')
    .map(l => l.trim())
    .filter(Boolean)
  return {
    name: labels.join('_'),
    labels,
    dir,
    rows: readManifest(dir),
  }
})
if (values.overview && !fs.existsSync(values.overview)) {
  fail(`${values.overview} not found: render it with jb2export --out`)
}
const contexts = (values.context ?? []).map(dir => ({
  name: `context_${path.basename(path.resolve(dir))}`,
  dir,
  rows: readManifest(dir),
}))
const names = [...sets, ...contexts].map(s => s.name)
if (new Set(names).size !== names.length) {
  fail(
    `two image directories share the name "${names.find((n, i) => names.indexOf(n) !== i)}": give each --context directory its own name`,
  )
}
const labels = sets.flatMap(s => s.labels)
if (new Set(labels).size !== labels.length) {
  fail(
    `two tracks share the name "${labels.find((l, i) => labels.indexOf(l) !== i)}": name each with --images a,b=dir`,
  )
}

if (!values.jbrowse !== !values.config) {
  fail('a live link needs both --jbrowse and --config')
}
const link = values.jbrowse
  ? liveLink({ jbrowse: values.jbrowse, config: values.config })
  : undefined
if (link && !sets[0].rows.some(r => r.spec)) {
  fail(
    `${path.join(sets[0].dir, 'manifest.tsv')} has no spec column to link from: it was written by a jb2export that predates it. Re-render with a current @jbrowse/img.`,
  )
}

const vcfText = readVcfText(vcf)

function trioOptions() {
  if (values.support) {
    throw new Error(
      '--support does not apply with --pedigree: a trio queue groups on the reads jb2export counted of the allele no parent is called with',
    )
  }
  const { trio, members } = readTrio({
    pedigreeText: fs.readFileSync(
      // trioOptions is only called with --pedigree
      /** @type {string} */ (values.pedigree),
      'utf8',
    ),
    samples: readVcf(vcfText).samples,
    child: values.child,
  })
  const named = members.map(m => m.sample)
  const stray = labels.filter(l => !named.includes(l))
  if (stray.length) {
    throw new Error(
      `--images names ${stray.join(', ')}, which is no sample of the trio: name each alignments track by its sample, ${named.join(', ')}`,
    )
  }
  return {
    trio,
    members,
    transmission: values.transmission
      ? parseTransmission(fs.readFileSync(values.transmission, 'utf8'))
      : [],
  }
}

let trio
try {
  trio = values.pedigree ? trioOptions() : undefined
} catch (/** @type {any} */ error) {
  fail(error.message)
}
if (!trio && !values.support) {
  const { samples, keys } = supportChoices(vcfText)
  fail(
    [
      'needs --support: the FORMAT keys the caller counts supporting reads under, the sample under review first, such as --support TUMOR:AD,NORMAL:AD.',
      `This VCF's samples: ${samples.join(', ') || 'none'}`,
      `Its numeric FORMAT keys: ${keys.join(', ') || 'none'}`,
      'Or --support jb2export, to group on the reads jb2export counted.',
    ].join('\n'),
  )
}
// given wherever there is no trio, or the run has failed by here
const supportArg = /** @type {string} */ (values.support)
let asked
try {
  asked = values.question
    ? readQuestion(fs.readFileSync(values.question, 'utf8'))
    : trio
      ? { question: TRIO_QUESTION, choices: trioVerdicts(trio.members) }
      : { question: QUESTION, choices: VERDICTS }
} catch (/** @type {any} */ error) {
  fail(`--question ${values.question}: ${error.message}`)
}
const fromImages = !trio && values.support === 'jb2export'
let cards
try {
  cards = buildCards({
    vcfText,
    sets,
    contexts,
    link,
    support: trio || fromImages ? [] : parseSupport(supportArg),
    trio,
    facets: [
      'FILTER',
      ...(values.facet ?? []).flatMap(f => f.split(',')).filter(Boolean),
    ],
  })
} catch (/** @type {any} */ error) {
  fail(error.message)
}

// A PNG states its size in its first chunk. The page reserves that box before
// the image loads, so a lazily loaded queue does not move under the cursor.
function pngSize(file) {
  const head = Buffer.alloc(24)
  const fd = fs.openSync(file, 'r')
  fs.readSync(fd, head, 0, 24, 0)
  fs.closeSync(fd)
  return head.toString('latin1', 1, 4) === 'PNG'
    ? { width: head.readUInt32BE(16), height: head.readUInt32BE(20) }
    : {}
}

const dirOf = new Map([...sets, ...contexts].map(s => [s.name, s.dir]))
for (const card of cards) {
  for (const image of [...card.images, ...card.context]) {
    const from =
      image.file &&
      path.join(/** @type {string} */ (dirOf.get(image.name)), image.file)
    if (image.src && fs.existsSync(from)) {
      const dest = path.join(out, 'img', image.name)
      fs.mkdirSync(dest, { recursive: true })
      fs.copyFileSync(from, path.join(dest, image.file))
      Object.assign(image, pngSize(from))
    } else if (image.src) {
      image.src = undefined
      image.status = 'absent'
    }
  }
}

const overview = values.overview && {
  src: `img/overview${path.extname(values.overview)}`,
  ...pngSize(values.overview),
}
if (overview) {
  fs.mkdirSync(path.join(out, 'img'), { recursive: true })
  fs.copyFileSync(
    /** @type {string} */ (values.overview),
    path.join(out, overview.src),
  )
}

// A facet every card agrees on filters nothing, and one with a value a card
// (an inserted sequence, a free-text field) is a search box, not a select.
const FACET_VALUES_MAX = 40

function facetOptions(cardList) {
  const byKey = new Map()
  for (const card of cardList) {
    for (const [key, value] of Object.entries(card.facets)) {
      const counts = byKey.get(key) ?? new Map()
      counts.set(value, (counts.get(value) ?? 0) + 1)
      byKey.set(key, counts)
    }
  }
  return [...byKey]
    .filter(([, counts]) => counts.size > 1 && counts.size <= FACET_VALUES_MAX)
    .map(([key, counts]) => ({
      key,
      values: [...counts].toSorted(([, a], [, b]) => b - a),
    }))
}

const title = values.title ?? path.basename(vcf)
const records = cards.filter(c => c.kind === 'record').length
const events = cards.length - records
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const data = {
  // verdicts are stored under this, so a portal rebuilt from the same callset
  // keeps its review and one built from another never inherits it
  portalId: crypto
    .createHash('sha256')
    .update(vcfText)
    .digest('hex')
    .slice(0, 12),
  title,
  eyebrow: trio
    ? `${plural(records, 'site')} · ${trio.members.map(m => `${m.sample} (${m.relationship})`).join(', ')}`
    : `${plural(records, 'record')}${events ? `, ${plural(events, 'event')}` : ''} · ${labels.join(' and ')}`,
  classes: trio ? TRIO_CLASSES : CLASSES,
  support: trio ? TRIO_SUPPORT : SUPPORT,
  supportFrom: trio
    ? 'the reads jb2export counted of the allele no parent is called with'
    : fromImages
      ? 'the reads jb2export counted'
      : `the caller's ${supportArg.replaceAll(',', ', ')}`,
  question: asked.question,
  verdicts: asked.choices,
  trio: trio ? { members: trio.members } : undefined,
  facets: facetOptions(cards),
  describe: describeKeys(vcfText, cards),
  cards,
  overview,
  footer: `Images by jb2export batch. Verdicts stay in this browser until exported.`,
}
fs.mkdirSync(out, { recursive: true })
fs.writeFileSync(
  path.join(out, 'index.html'),
  await renderPage({ data, title }),
)
console.log(`wrote ${cards.length} cards to ${path.join(out, 'index.html')}`)
const bare = cards.filter(c => c.images.every(i => !i.src)).length
if (bare) {
  console.warn(
    `  ${bare} of them have no image: the manifest names files that failed to render or are not in ${sets.map(s => s.dir).join(', ')}`,
  )
}
