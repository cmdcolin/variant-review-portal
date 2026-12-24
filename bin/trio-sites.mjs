#!/usr/bin/env node
import fs from 'node:fs'
import { parseArgs } from 'node:util'

import { messageOf, reportErrors } from '../lib/errors.mjs'
import { lineBatches } from '../lib/files.mjs'
import {
  DEFAULT_TRIO_CLASSES,
  parseRegion,
  parseTransmission,
  readTrio,
  siteSelector,
  TRIO_CLASSES,
} from '../lib/trio.mjs'

reportErrors('variant-review-trio-sites')

const HELP = `Usage: variant-review-trio-sites --vcf <file> --pedigree <file> --out <file>

Writes the sites of a trio VCF where the Mendelian check flags the child's
genotype, as a VCF for jb2export batch --sites and variant-review-portal.

  variant-review-trio-sites --vcf trio.vcf.gz --pedigree family.ped \\
    --region chr1:190000000-200000000 --out sites.vcf

Options:
  --vcf           the trio's VCF (plain or bgzipped)
  --pedigree      a PLINK .fam or .ped, or a table whose header names SampleID or
                  IID, FatherID or PAT, MotherID or MAT and Sex, as 1000 Genomes'
                  20130606_g1k_3202_samples_ped_population.txt does
  --child         the child whose trio to check, where the VCF holds several
  --classes       the classes to keep, comma separated (default:
                  ${DEFAULT_TRIO_CLASSES.join(',')}); also consistent, unsettled
  --region        chrom:start-end, 1-based and inclusive, or a contig alone
  --transmission  a JSON list of { refName, sex, from } entries, the assembly's
                  transmission slot, for sex chromosomes and organelles; refName
                  is the VCF's CHROM. Left out, every contig takes the
                  autosomal rule
  --out           the VCF to write
`

/** @returns {never} */
function fail(message) {
  console.error(`variant-review-trio-sites: ${message}`)
  process.exit(1)
}

const { values } = parseArgs({
  options: {
    vcf: { type: 'string' },
    pedigree: { type: 'string' },
    child: { type: 'string' },
    classes: { type: 'string' },
    region: { type: 'string' },
    transmission: { type: 'string' },
    out: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
})

if (values.help) {
  console.log(HELP)
  process.exit(0)
}
if (!values.vcf || !values.pedigree || !values.out) {
  fail('needs --vcf, --pedigree and --out. See --help.')
}
const classes = values.classes
  ? values.classes.split(',').map(c => c.trim())
  : DEFAULT_TRIO_CLASSES
const unknown = classes.filter(c => !Object.hasOwn(TRIO_CLASSES, c))
if (unknown.length) {
  fail(
    `--classes ${unknown.join(',')}: the classes are ${Object.keys(TRIO_CLASSES).join(', ')}`,
  )
}

const pedigreeText = fs.readFileSync(values.pedigree, 'utf8')
/** @type {ReturnType<typeof siteSelector>} */
let selector
try {
  selector = siteSelector({
    readMembers: samples =>
      readTrio({ pedigreeText, samples, child: values.child }),
    classes,
    region: values.region ? parseRegion(values.region) : undefined,
    transmission: values.transmission
      ? parseTransmission(fs.readFileSync(values.transmission, 'utf8'))
      : [],
  })
} catch (/** @type {any} */ error) {
  fail(messageOf(error))
}

// Written beside the output and moved there when whole, so a run that stops half
// way leaves no short VCF that reads as a finished one. A pipe, such as
// `--out >(bgzip > sites.vcf.gz)`, has no beside.
const { out, vcf } = values
const isFile =
  // /dev/stdout reads as a file where the shell sends it to one
  !/^\/(dev|proc)\//.test(out) &&
  (fs.statSync(out, { throwIfNoEntry: false })?.isFile() ?? true)
const target = isFile ? `${out}.partial` : out
const fd = fs.openSync(target, 'w')
let kept = 0
let members
try {
  for await (const lines of lineBatches(vcf)) {
    const taken = lines.filter(line => selector.take(line))
    if (taken.length) {
      // writeSync may write a part and say so; this writes the whole or throws
      fs.writeFileSync(fd, `${taken.join('\n')}\n`)
      kept += taken.filter(line => !line.startsWith('#')).length
    }
  }
  ;({ members } = selector.finish())
  fs.closeSync(fd)
  if (isFile) {
    fs.renameSync(target, out)
  }
} catch (error) {
  if (isFile) {
    fs.rmSync(target, { force: true })
  }
  throw error
}
const found = Object.entries(selector.counts)
  .filter(([, n]) => n)
  .map(([c, n]) => `${TRIO_CLASSES[c]} ${n}`)
  .join(', ')
// not on stdout, which may be where the VCF went
console.error(
  `${members.map(m => `${m.sample} (${m.relationship})`).join(', ')}: ${found || 'no record'}. Wrote ${kept} sites to ${out}`,
)
