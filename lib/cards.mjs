// Manifests and a VCF in, cards out. Pure: no file is read here, so the tests
// hand it strings.
import crypto from 'node:crypto'

import VCF from '@gmod/vcf'

import {
  classifySite,
  novelCount,
  readsSay,
  ruleFor,
  TRIO_CLASSES,
  whyOf,
} from './trio.mjs'

const MANIFEST_COLUMNS = ['file', 'locs', 'name', 'line', 'event', 'status']

// JBrowse's own buckets (plugins/variants variantSvType.ts): a caller's TRA is
// a breakend, and DUP:TANDEM is a duplication.
const CLASS_OF = {
  DEL: 'DEL',
  DUP: 'DUP',
  INS: 'INS',
  INV: 'INV',
  CNV: 'CNV',
  BND: 'BND',
  TRA: 'BND',
}

export const CLASSES = {
  SNV: 'SNV',
  MNV: 'MNV',
  DEL: 'Deletion',
  DUP: 'Duplication',
  INS: 'Insertion',
  INV: 'Inversion',
  CNV: 'Copy number',
  BND: 'Breakend',
  OTHER: 'Other',
  EVENT: 'Event',
}

export function svClass(svtype) {
  const token = `${svtype ?? ''}`.toUpperCase().split(':')[0].trim()
  return CLASS_OF[token] ?? 'OTHER'
}

/**
 * The class of a record with no SVTYPE, read off the alleles it spells out: the
 * first ALT against REF.
 */
export function smallVariantClass(ref, alt) {
  if (!/^[ACGTN]+$/i.test(ref ?? '') || !/^[ACGTN]+$/i.test(alt ?? '')) {
    return 'OTHER'
  }
  return ref.length === alt.length
    ? ref.length === 1
      ? 'SNV'
      : 'MNV'
    : alt.length > ref.length
      ? 'INS'
      : 'DEL'
}

/**
 * The rows of one `jb2export batch --manifest` run. A manifest from a
 * `@jbrowse/img` that predates the `line` column cannot be joined to the VCF,
 * and says so here rather than producing cards with no facts on them.
 */
export function parseManifest(text) {
  const [head, ...lines] = text.split(/\r?\n/).filter(l => l.length)
  const columns = (head ?? '').split('\t')
  const missing = MANIFEST_COLUMNS.filter(c => !columns.includes(c))
  if (missing.length) {
    throw new Error(
      `manifest.tsv has no ${missing.join(', ')} column: it was written by a jb2export that predates them. Re-render with a current @jbrowse/img.`,
    )
  }
  return lines.map(l => {
    const f = l.split('\t')
    const at = name => f[columns.indexOf(name)] ?? ''
    // `17/41,0/55`: per alignments track, reads counted over reads covering
    const pairs = name =>
      columns.includes(name) && at(name) !== ''
        ? at(name)
            .split(',')
            .map(pair => pair.split('/').map(Number))
            .map(([reads, depth]) => ({ reads, depth }))
        : undefined
    return {
      file: at('file'),
      locs: at('locs').split(' ').filter(Boolean),
      name: at('name'),
      line: at('line') ? Number(at('line')) : undefined,
      event: at('event'),
      // reads joining the image's windows, per alignments track; absent for an
      // image of one window, and from a jb2export that did not count
      links:
        columns.includes('links') && at('links') !== ''
          ? at('links').split(',').map(Number)
          : undefined,
      // the reads with the record's ALT over the reads covering it, absent
      // where the record named no column to count at
      alt: pairs('alt'),
      // the view jb2export drew, as a session spec opens it
      spec:
        columns.includes('spec') && at('spec')
          ? JSON.parse(at('spec'))
          : undefined,
      status: at('status'),
    }
  })
}

const IMPACTS = ['HIGH', 'MODERATE', 'LOW', 'MODIFIER']

const impactRank = e => {
  const i = IMPACTS.indexOf(e.impact)
  return i === -1 ? IMPACTS.length : i
}

// SnpEff's ANN and VEP's CSQ both name their pipe-separated columns in the
// header, after the last colon of the description.
const ANNOTATION_COLUMNS = {
  gene: ['gene_name', 'symbol'],
  effect: ['annotation', 'consequence'],
  impact: ['annotation_impact', 'impact'],
  protein: ['hgvs.p', 'hgvsp'],
  coding: ['hgvs.c', 'hgvsc'],
}

function annotationReader(parser) {
  for (const key of ['ANN', 'CSQ']) {
    const description = /** @type {{ Description?: string } | undefined} */ (
      parser.getMetadata('INFO', key)
    )?.Description
    if (description) {
      const names = description
        .slice(description.lastIndexOf(':') + 1)
        .split('|')
        .map(n => n.replaceAll(/['"]/g, '').trim().toLowerCase())
      const at = Object.fromEntries(
        Object.entries(ANNOTATION_COLUMNS).map(([k, wanted]) => [
          k,
          names.findIndex(n => wanted.includes(n)),
        ]),
      )
      if (at.gene !== -1 && at.effect !== -1) {
        return info =>
          (info[key] ?? []).map(entry => {
            const f = `${entry}`.split('|')
            return {
              genes: (f[at.gene] ?? '').split('&').filter(Boolean),
              effects: (f[at.effect] ?? '').split('&').filter(Boolean),
              impact: f[at.impact] ?? '',
              change: hgvsChange(f[at.protein]) || hgvsChange(f[at.coding]),
            }
          })
      }
    }
  }
  return () => []
}

const CHANGE_MAX = 28

// `p.Val600Glu` or `c.1799T>A`, with the transcript VEP writes before it
// (`ENSP…:p.Val600Glu`) taken off. A deletion's HGVS spells out every base.
function hgvsChange(field) {
  const change = /(?:^|:)([pcn]\.[^:]+)$/.exec(field ?? '')?.[1] ?? ''
  return change.length > CHANGE_MAX ? `${change.slice(0, CHANGE_MAX)}…` : change
}

const unique = list => [...new Set(list)]

/**
 * What the annotator said at its highest impact: the genes, what happens to
 * them, and how severe it rated that. A record spanning forty genes at MODIFIER
 * and one at HIGH is about the one.
 */
export function topAnnotation(entries) {
  const best = Math.min(...entries.map(impactRank))
  const top = entries.filter(e => impactRank(e) === best)
  return entries.length
    ? {
        genes: unique(top.flatMap(e => e.genes)),
        effects: unique(top.flatMap(e => e.effects)).map(e =>
          e.replaceAll('_', ' '),
        ),
        impact: top[0].impact,
        change: top.find(e => e.change)?.change ?? '',
      }
    : { genes: [], effects: [], impact: '', change: '' }
}

/** The VCF's records by 1-based line number, parsed by `@gmod/vcf`. */
export function readVcf(text) {
  const lines = text.split('\n')
  const header = lines.filter(l => l.startsWith('#')).join('\n')
  const parser = new VCF({ header })
  return {
    record(lineNo) {
      const line = lines[lineNo - 1]
      return line && !line.startsWith('#') ? parser.parseLine(line) : undefined
    },
    annotations: annotationReader(parser),
    describe(kind, id) {
      return /** @type {{ Description?: string } | undefined} */ (
        parser.getMetadata(kind, id)
      )?.Description
    },
    has(kind, id) {
      return !!parser.getMetadata(kind, id)
    },
    alleleCounts(key) {
      const format = /** @type {{ Number?: string } | undefined} */ (
        parser.getMetadata('FORMAT', key)
      )
      return format?.Number === 'R'
    },
    samples: parser.samples,
  }
}

const first = v => (Array.isArray(v) ? v[0] : v)

// An inserted sequence or forty transcripts of annotation is a kilobyte a
// reviewer never reads on a card; the VCF line still has it.
const INFO_VALUE_MAX = 96

function clip(text) {
  return text.length > INFO_VALUE_MAX
    ? `${text.slice(0, INFO_VALUE_MAX)}… (${text.length.toLocaleString('en-US')} characters)`
    : text
}

const ALLELE_MAX = 12

function clipAllele(bases) {
  return bases.length > ALLELE_MAX
    ? `${bases.slice(0, ALLELE_MAX)}…(${bases.length})`
    : bases
}

const ALLELE_ID_MAX = 40

// An allele to tell records apart by: whole where it is short, and for one
// spelling out kilobases a digest of them.
function alleleId(bases) {
  return bases.length > ALLELE_ID_MAX
    ? `${clipAllele(bases)}#${crypto.createHash('sha256').update(bases).digest('hex').slice(0, 8)}`
    : bases
}

function infoRows(info) {
  return Object.entries(info).map(([key, value]) => [
    key,
    value === true
      ? ''
      : Array.isArray(value) && value.length > 3
        ? `${clip(`${value[0]}`)} and ${value.length - 1} more`
        : clip(Array.isArray(value) ? value.join(', ') : `${value}`),
  ])
}

function fieldRows(fields) {
  return Object.entries(fields)
    .map(([key, value]) => [
      key,
      Array.isArray(value) && value.length > 1 ? value.join(',') : first(value),
    ])
    .filter(([, value]) => value !== undefined && value !== '')
}

// Past this a callset is a cohort, and a card listing every genotype is a
// matrix nobody reads off a card.
const SAMPLES_MAX = 4

function sampleRows(variant) {
  if (variant.sampleNames.length > SAMPLES_MAX) {
    return []
  }
  return Object.entries(variant.SAMPLES()).map(([name, fields]) => ({
    name,
    fields: fieldRows(fields),
  }))
}

function recordFacts(variant, vcf) {
  const info = variant.INFO ?? {}
  const svtype = first(info.SVTYPE)
  const ref = variant.REF ?? ''
  const [alt = ''] = variant.ALT ?? []
  const cls = svtype ? svClass(svtype) : smallVariantClass(ref, alt)
  const svlen = first(info.SVLEN)
  const inserted = first(info.SVINSLEN)
  const end = first(info.END)
  // An insertion's END is its anchor base, so END - POS says nothing of its
  // length: the caller's own SVINSLEN does, where SVLEN is absent.
  const size =
    typeof svlen === 'number'
      ? Math.abs(svlen)
      : !svtype
        ? cls === 'INS' || cls === 'DEL'
          ? Math.abs(alt.length - ref.length)
          : undefined
        : cls === 'INS'
          ? typeof inserted === 'number'
            ? inserted
            : undefined
          : typeof end === 'number' && !info.CHR2 && end > variant.POS
            ? end - variant.POS
            : undefined
  return {
    chrom: variant.CHROM,
    pos: variant.POS,
    vcfId: variant.ID?.join(',') ?? '',
    svtype: svtype ?? '',
    cls,
    size,
    // the alleles of a record that spells them out, short enough to print
    change:
      !svtype && ref && alt
        ? `${clipAllele(ref)}>${(variant.ALT ?? []).map(clipAllele).join(',')}`
        : '',
    alt: (variant.ALT ?? []).join(','),
    alleleId: `${alleleId(ref)}>${(variant.ALT ?? []).map(alleleId).join(',')}`,
    filter:
      variant.FILTER === 'PASS'
        ? 'PASS'
        : Array.isArray(variant.FILTER)
          ? variant.FILTER.join(';')
          : '.',
    qual: variant.QUAL ?? undefined,
    eventType: first(info.EVENTTYPE) ?? '',
    annotation: topAnnotation(vcf.annotations(info)),
    samples: sampleRows(variant),
    info: infoRows(info),
  }
}

/**
 * An image and the alignments tracks drawn in it, in track order: a set named
 * `tumor,normal` holds both in one picture, and each takes its own count.
 */
function shotOf(name, row) {
  return {
    name,
    src:
      row?.status === 'failed' ? undefined : row && `img/${name}/${row.file}`,
    file: row?.file,
    status: row?.status ?? 'absent',
  }
}

function lociWidth(locs) {
  return locs.reduce((sum, loc) => {
    const [start, end] = loc.slice(loc.lastIndexOf(':') + 1).split('-')
    return sum + Number(end) - Number(start)
  }, 0)
}

function contextFor(contexts, find) {
  return contexts.map(({ name, rows }) => {
    const row = find(rows)
    return {
      ...shotOf(name, row),
      locs: row?.locs ?? [],
      bp: row ? lociWidth(row.locs) : undefined,
    }
  })
}

function imagesFor(sets, find) {
  return sets.map(({ name, labels, rows }) => {
    const row = find(rows)
    const counted = [row?.links, row?.alt].find(
      c => c && c.length !== labels.length,
    )
    if (counted) {
      throw new Error(
        `${row.file} counts reads for ${counted.length} alignments track${counted.length === 1 ? '' : 's'} and --images names ${labels.length} (${labels.join(', ')}): name each track in the image, in track order, as --images tumor,normal=dir`,
      )
    }
    return {
      ...shotOf(name, row),
      // `split` is the reads joining the image's windows and `alt` the reads
      // with the ALT, of the `depth` covering it. A deletion of two windows has
      // both: the reads split at it, and the reads carrying it as a gap. One
      // too long for any read to span has no gapped count to give.
      // `reads` is the lane's supporting reads, either kind.
      lanes: labels.map((label, i) => {
        const split = row?.links?.[i]
        const { reads: alt, depth } = row?.alt?.[i] ?? {}
        return {
          label,
          ...(split === undefined ? {} : { split }),
          ...(alt === undefined || (split !== undefined && !depth)
            ? {}
            : { alt, depth }),
          ...(split === undefined && alt === undefined
            ? {}
            : { reads: (split ?? 0) + (alt ?? 0) }),
        }
      }),
    }
  })
}

// What jb2export counted off the image: split reads joining its windows, and
// reads with the ALT at the record's variant. A read
// counted in a control is any read at all, so a noisy base in one normal read
// files a call under `control`. The classes order a queue; the picture decides
// a card.
export const SUPPORT = {
  none: 'No support counted',
  control: 'Support in a control too',
  unchecked: 'A control not counted',
  sample: 'Support in the sample only',
  uncounted: 'Not counted',
}

// no read covering the site is no evidence that the control lacks the call
const isCounted = ({ reads, depth }) =>
  reads !== undefined && !(depth === 0 && reads === 0)

/**
 * What a card's counts say, in the order a reviewer wants the queue: a call no
 * read supports, a call the control carries too, a call whose control was
 * never counted, a call only the sample carries. The first lane is the sample
 * under review; the rest are controls.
 */
export function supportOf([sample, ...controls]) {
  return sample?.reads === undefined
    ? 'uncounted'
    : sample.reads === 0
      ? 'none'
      : controls.some(c => c.reads > 0)
        ? 'control'
        : controls.every(isCounted)
          ? 'sample'
          : 'unchecked'
}

/**
 * What `--support` can name in this VCF: its sample columns, and the numeric
 * FORMAT keys its own header declares. nanomonsv declares its counts Float.
 */
export function supportChoices(vcfText) {
  const keys = [
    ...vcfText.matchAll(/^##FORMAT=<ID=([^,>]+)[^>]*Type=(?:Integer|Float)/gm),
  ].map(m => m[1])
  return { samples: readVcf(vcfText).samples, keys }
}

/**
 * `AD,NAD` or `tumor:DV,normal:DV`: the FORMAT keys a caller counts the reads
 * carrying the ALT under, the sample under review first and its controls
 * after. A key alone reads the first sample column.
 */
export function parseSupport(arg) {
  return arg
    .split(',')
    .map(term => term.trim())
    .filter(Boolean)
    .map(term => {
      const at = term.lastIndexOf(':')
      return at === -1
        ? { term, key: term }
        : { term, sample: term.slice(0, at), key: term.slice(at + 1) }
    })
}

function checkSupport(vcf, support) {
  for (const { term, sample, key } of support) {
    if (!vcf.has('FORMAT', key)) {
      throw new Error(
        `--support ${term}: the VCF header defines no FORMAT key ${key}`,
      )
    }
    if (
      sample === undefined ? !vcf.samples.length : !vcf.samples.includes(sample)
    ) {
      throw new Error(
        sample === undefined
          ? `--support ${term}: the VCF has no sample columns`
          : `--support ${term}: the VCF has no sample column ${sample}, only ${vcf.samples.join(', ')}`,
      )
    }
  }
}

const sum = list => list.reduce((a, b) => a + b, 0)

// A Number=R key such as GATK's AD leads with the REF's reads. Some callers
// declare AD Number=. and write it the same way, with more counts than ALTs.
// Its total is the reads there, none of them being no count at all.
function callerLanes(variant, vcf, support) {
  const samples = variant.SAMPLES()
  return support.map(({ term, sample = vcf.samples[0], key }) => {
    const value = samples[sample]?.[key]
    const perAllele = Array.isArray(value) ? value : [value]
    const refFirst =
      (key === 'AD' && perAllele.length > (variant.ALT ?? []).length) ||
      vcf.alleleCounts(key)
    const counts = (refFirst ? perAllele.slice(1) : perAllele).filter(
      n => typeof n === 'number',
    )
    return {
      label: term,
      reads: counts.length ? sum(counts) : undefined,
      depth: refFirst
        ? sum(perAllele.filter(n => typeof n === 'number'))
        : undefined,
    }
  })
}

// FILTER is a column and the rest are INFO keys; a flag is its own name
function facetValues(variant, keys) {
  const info = variant.INFO ?? {}
  return Object.fromEntries(
    keys.flatMap(key => {
      const value =
        key === 'FILTER'
          ? Array.isArray(variant.FILTER)
            ? variant.FILTER.join(';')
            : variant.FILTER
          : info[key] === true
            ? key
            : Array.isArray(info[key])
              ? info[key].join(', ')
              : info[key]
      return value === undefined || value === null ? [] : [[key, `${value}`]]
    }),
  )
}

/**
 * The trio at a record: its class and why, and each member's call and the
 * reads its lane counted. The child's lane is the sample and the parents'
 * the controls, counted on the allele no parent is called with where that is
 * known.
 */
function trioFacts(variant, { trio, members, transmission }, lanes) {
  const samples = variant.SAMPLES()
  const gtOf = sample =>
    samples[sample] === undefined
      ? undefined
      : `${first(samples[sample].GT) ?? '.'}`
  const genotypes = Object.fromEntries(
    members.map(m => [m.sample, gtOf(m.sample) ?? '.']),
  )
  const rule = ruleFor(transmission, variant.CHROM)
  const cls = classifySite(trio, gtOf, rule) ?? 'unsettled'
  const ref = variant.REF ?? ''
  const alts = variant.ALT ?? []
  const { novel, why } = whyOf(cls, {
    members,
    genotypes,
    ref,
    alts,
    sex: trio.sex,
    rule,
  })
  const calls = members.map(m => ({
    ...m,
    gt: genotypes[m.sample],
    fields: fieldRows(samples[m.sample] ?? {}).filter(([key]) => key !== 'GT'),
    count: novelCount(
      lanes.find(l => l.label === m.sample),
      novel,
      ref,
      alts,
    ),
  }))
  return {
    cls,
    support: supportOf(
      calls.map(({ count }) =>
        count?.novel ? { reads: count.reads, depth: count.depth } : {},
      ),
    ),
    trio: {
      members: calls,
      why: [why, ...(cls === 'deNovoCandidate' ? readsSay(calls) : [])].join(
        '; ',
      ),
    },
  }
}

const trioRank = card => Object.keys(TRIO_CLASSES).indexOf(card.cls)

// POS sits a base outside the sequence for a breakend at a telomere
const TELOMERE = 1

function drawnAt(locs, { CHROM, POS }) {
  return locs.some(loc => {
    const at = loc.lastIndexOf(':')
    const [start, end] = loc
      .slice(at + 1)
      .split('-')
      .map(Number)
    return (
      loc.slice(0, at).toLowerCase() === CHROM.toLowerCase() &&
      POS >= start - TELOMERE &&
      POS <= end + TELOMERE
    )
  })
}

// Images join their records on the VCF line, which a header line more or a
// record less moves: the picture of one call would sit on the card of another.
function checkDrawn(row, variant) {
  if (row.locs.length && !drawnAt(row.locs, variant)) {
    throw new Error(
      `${row.file} shows ${row.locs.join(' ')}, and line ${row.line} of this VCF is ${variant.CHROM}:${variant.POS}: the images were rendered from a different version of the VCF. Build from the VCF they were rendered from, or render them again.`,
    )
  }
}

/**
 * One card per row of the first image set, which holds the sample under review;
 * every other set (a second caller's tracks, a control rendered apart) is
 * joined to it on the record's VCF line, or on the label for an event's image.
 *
 * `link` builds a card's live URL from its loci, or is absent. `support`, from
 * `parseSupport`, groups the queue on the caller's counts instead of the reads
 * jb2export counted, wherever a record has them.
 *
 * @typedef {{ name: string, rows: ReturnType<typeof parseManifest> }} Run
 *
 * @param {object} options
 * @param {string} options.vcfText
 * @param {(Run & { labels: string[] })[]} options.sets
 * @param {ReturnType<typeof liveLink>} [options.link]
 * @param {string[]} [options.facets]
 * @param {ReturnType<typeof parseSupport>} [options.support]
 * @param {ReturnType<typeof import('./trio.mjs').readTrio> &
 *   { transmission: ReturnType<typeof import('./trio.mjs').parseTransmission> }
 * } [options.trio]
 * @param {Run[]} [options.contexts]
 */
export function buildCards({
  vcfText,
  sets,
  link,
  facets = [],
  support = [],
  trio,
  contexts = [],
}) {
  const vcf = readVcf(vcfText)
  checkSupport(vcf, support)
  const [primary] = sets
  const records = primary.rows.filter(r => r.line !== undefined)
  const membersOf = new Map()
  for (const r of records) {
    if (r.event) {
      membersOf.set(r.event, (membersOf.get(r.event) ?? 0) + 1)
    }
  }
  const evidence = find => {
    const images = imagesFor(sets, find)
    const lanes = images.flatMap(i => i.lanes)
    return {
      images,
      context: contextFor(contexts, find),
      lanes,
      support: supportOf(lanes),
    }
  }
  const cards = primary.rows.map(row => {
    const base = {
      locs: row.locs,
      event: row.event,
      url: row.spec && link?.(row.spec),
    }
    if (row.line === undefined) {
      return {
        ...base,
        ...evidence(rows =>
          rows.find(r => r.line === undefined && r.event === row.event),
        ),
        id: `event:${row.event}`,
        kind: 'event',
        cls: 'EVENT',
        title: row.event,
        members: membersOf.get(row.event) ?? 0,
        genes: [],
        effects: [],
        impact: '',
        change: '',
        facets: {},
        samples: [],
        info: [],
      }
    }
    const variant = vcf.record(row.line)
    if (!variant) {
      throw new Error(
        `manifest line ${row.line} is not a record of this VCF: the manifest was rendered from a different file`,
      )
    }
    const { annotation, change, ...facts } = recordFacts(variant, vcf)
    const counted = evidence(rows => {
      const drawn = rows.find(r => r.line === row.line)
      if (drawn) {
        checkDrawn(drawn, variant)
      }
      return drawn
    })
    const caller = callerLanes(variant, vcf, support)
    return {
      ...base,
      ...facts,
      ...annotation,
      // the protein or coding change the annotator wrote, else the alleles. A
      // structural variant has neither: SnpEff's HGVS for one is a
      // translocation's `t(1;6)(;)(n.33053495)`.
      change: facts.svtype
        ? ''
        : annotation.change === ''
          ? change
          : annotation.change,
      alleles: change,
      facets: facetValues(variant, facets),
      ...counted,
      support:
        caller[0]?.reads === undefined ? counted.support : supportOf(caller),
      id: `${row.line}`,
      kind: 'record',
      line: row.line,
      title:
        facts.vcfId === ''
          ? `${facts.chrom}:${facts.pos.toLocaleString('en-US')}`
          : facts.vcfId,
      ...(trio ? trioFacts(variant, trio, counted.lanes) : {}),
    }
  })
  for (const key of facets) {
    if (
      key !== 'FILTER' &&
      !vcf.has('INFO', key) &&
      !cards.some(c => Object.hasOwn(c.facets, key))
    ) {
      throw new Error(
        `--facet ${key}: neither the VCF header nor a record has an INFO key ${key}`,
      )
    }
  }
  return trio ? cards.toSorted((a, b) => trioRank(a) - trioRank(b)) : cards
}

/**
 * The header's own words for every FILTER, INFO and FORMAT key the cards show,
 * so a card can say what `NAF` or `Too_low_VAF` means where it prints it.
 */
export function describeKeys(vcfText, cards) {
  const vcf = readVcf(vcfText)
  const described = (kind, ids) =>
    Object.fromEntries(
      unique(ids)
        .map(id => [id, vcf.describe(kind, id)])
        .filter(([, text]) => text),
    )
  return {
    FILTER: described(
      'FILTER',
      cards.flatMap(c => (c.filter ?? '').split(';')),
    ),
    INFO: described(
      'INFO',
      cards.flatMap(c => [
        ...c.info.map(([key]) => key),
        ...Object.keys(c.facets),
      ]),
    ),
    FORMAT: described(
      'FORMAT',
      cards.flatMap(c => c.samples.flatMap(s => s.fields.map(([key]) => key))),
    ),
  }
}

/**
 * The URL that opens a card live in the view its image was drawn in: the
 * manifest's `spec`, over the config the images were rendered from.
 */
export function liveLink({ jbrowse, config }) {
  return view => {
    const spec = encodeURIComponent(JSON.stringify({ views: [view] }))
    return `${jbrowse}?config=${encodeURIComponent(config)}&session=spec-${spec}`
  }
}
