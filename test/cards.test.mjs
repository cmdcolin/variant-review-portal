import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  fromHash,
  fromTsv,
  matches,
  mergeEdits,
  sizeLabel,
  sortCards,
  sortOptions,
  toHash,
  toTsv,
  unexported,
} from '../lib/review.mjs'
import {
  buildCards,
  describeKeys,
  liveLink,
  parseManifest,
  parseSupport,
  smallVariantClass,
  supportChoices,
  supportOf,
  svClass,
} from '../lib/cards.mjs'

const VCF = [
  '##fileformat=VCFv4.4',
  '##INFO=<ID=SVTYPE,Number=1,Type=String,Description="">',
  '##INFO=<ID=SVLEN,Number=A,Type=Integer,Description="">',
  '##INFO=<ID=END,Number=1,Type=Integer,Description="">',
  '##INFO=<ID=EVENT,Number=A,Type=String,Description="">',
  '##INFO=<ID=EVENTTYPE,Number=A,Type=String,Description="">',
  '#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO',
  'chr3\t25000\ta\tN\tN[chr10:58000[\t60\tPASS\tSVTYPE=BND;EVENT=der3;EVENTTYPE=CHROMOPLEXY',
  'chr1\t9000\t.\tN\t<DEL>\t.\tLowQual\tSVTYPE=DEL;END=9172;SVLEN=-172',
  'chr1\t5000\tins1\tN\t<INS>\t.\tPASS\tSVTYPE=INS;SVLEN=312',
].join('\n')

const head = 'file\tlocs\tname\tline\tevent\tlinks\tstatus'
const TUMOR = [
  head,
  '1_a.png\tchr3:24400-25600 chr10:57400-58600\ta\t8\tder3\t29\tok',
  '2_del.png\tchr1:8400-9772\t\t9\t\t\tok',
  '3_ins.png\tchr1:4400-5600\tins1\t10\t\t\tfailed',
  'event_1_der3.png\tchr3:24400-26000 chr10:57400-58800 chr12:71400-72800\tder3\t\tder3\t33\tok',
].join('\n')
// a control rendered with --limit 2: the insertion and the event are absent,
// and no read of it joins the junction's panels
const NORMAL = [
  head,
  '1_a.png\tchr3:24400-25600 chr10:57400-58600\ta\t8\tder3\t0\tok',
  '2_del.png\tchr1:8400-9772\t\t9\t\t\tok',
].join('\n')

function cards(link) {
  return buildCards({
    vcfText: VCF,
    link,
    sets: [
      { name: 'tumor', labels: ['tumor'], rows: parseManifest(TUMOR) },
      { name: 'normal', labels: ['normal'], rows: parseManifest(NORMAL) },
    ],
  })
}

test('a manifest from before the line column is refused by name', () => {
  assert.throws(
    () => parseManifest('file\tloc1\tloc2\tname\tstatus\nx.png\ta\tb\tn\tok'),
    /no locs, line, event column.*predates/,
  )
})

test('a card carries the facts of the VCF line its manifest row names', () => {
  const [bnd, del, ins] = cards()
  assert.deepEqual(
    [bnd.cls, bnd.title, bnd.filter, bnd.qual, bnd.event, bnd.eventType],
    ['BND', 'a', 'PASS', 60, 'der3', 'CHROMOPLEXY'],
  )
  // no ID: titled by where it is, and keyed by its line either way
  assert.deepEqual(
    [del.cls, del.title, del.size, del.filter, del.id],
    ['DEL', 'chr1:9,000', 172, 'LowQual', '9'],
  )
  assert.deepEqual([ins.cls, ins.size], ['INS', 312])
})

test('every image set joins on the line, and says why one is missing', () => {
  const [bnd, , ins, event] = cards()
  assert.deepEqual(bnd.images, [
    {
      name: 'tumor',
      src: 'img/tumor/1_a.png',
      file: '1_a.png',
      status: 'ok',
      lanes: [{ label: 'tumor', split: 29, reads: 29 }],
    },
    {
      name: 'normal',
      src: 'img/normal/1_a.png',
      file: '1_a.png',
      status: 'ok',
      lanes: [{ label: 'normal', split: 0, reads: 0 }],
    },
  ])
  assert.deepEqual(
    ins.images.map(i => [i.src, i.status]),
    [
      [undefined, 'failed'],
      [undefined, 'absent'],
    ],
  )
  assert.equal(event.images[1].status, 'absent')
})

// one run with both alignments tracks: one picture, a count for each
const BOTH = [
  head,
  '1_a.png\tchr3:24400-25600 chr10:57400-58600\ta\t8\tder3\t29,2\tok',
  '2_del.png\tchr1:8400-9772\t\t9\t\t\tok',
].join('\n')

test('one image of two tracks is one picture with a count for each track', () => {
  const [bnd, del] = buildCards({
    vcfText: VCF,
    sets: [
      {
        name: 'tumor_normal',
        labels: ['tumor', 'normal'],
        rows: parseManifest(BOTH),
      },
    ],
  })
  assert.deepEqual(
    [bnd.images.length, bnd.images[0].src, bnd.lanes, bnd.support],
    [
      1,
      'img/tumor_normal/1_a.png',
      [
        { label: 'tumor', split: 29, reads: 29 },
        { label: 'normal', split: 2, reads: 2 },
      ],
      'control',
    ],
  )
  assert.deepEqual(
    [del.lanes.map(l => l.reads), del.support],
    [[undefined, undefined], 'uncounted'],
  )
})

test('an image counting more tracks than --images names is refused', () => {
  assert.throws(
    () =>
      buildCards({
        vcfText: VCF,
        sets: [{ name: 't', labels: ['t'], rows: parseManifest(BOTH) }],
      }),
    /1_a.png counts reads for 2 alignments tracks and --images names 1 \(t\)/,
  )
})

const lane = reads => ({ reads })

test('the counts on a card’s lanes say how far the reads support it', () => {
  assert.deepEqual(
    [
      supportOf([lane(0), lane(0)]),
      supportOf([lane(12), lane(3)]),
      supportOf([lane(12), lane(0)]),
      // one panel
      supportOf([lane(12)]),
      supportOf([lane(undefined), lane(5)]),
      // a control nobody counted, or with no read there, is not a clean one
      supportOf([lane(12), lane(undefined)]),
      supportOf([lane(12), { reads: 0, depth: 0 }]),
      supportOf([lane(12), lane(undefined), lane(3)]),
    ],
    [
      'none',
      'control',
      'sample',
      'sample',
      'uncounted',
      'unchecked',
      'unchecked',
      'control',
    ],
  )
  const [bnd, del] = cards()
  assert.deepEqual([bnd.support, del.support], ['sample', 'uncounted'])
})

test('a manifest with no links column still builds cards, uncounted', () => {
  const old = 'file\tlocs\tname\tline\tevent\tstatus'
  const [card] = buildCards({
    vcfText: VCF,
    sets: [
      {
        name: 't',
        labels: ['t'],
        rows: parseManifest(
          `${old}\n1_a.png\tchr3:24900-25100 chr10:57900-58100\ta\t8\tder3\tok`,
        ),
      },
    ],
  })
  assert.equal(card.support, 'uncounted')
})

test('the support filter leaves the cards of one kind', () => {
  const all = cards()
  const filter = {
    cls: 'all',
    event: 'all',
    support: 'sample',
    verdictFilter: 'all',
    q: '',
    verdicts: {},
  }
  assert.deepEqual(
    all.filter(c => matches(c, filter)).map(c => c.id),
    ['8'],
  )
  // the control's run drew no image of the event
  assert.deepEqual(
    all
      .filter(c => matches(c, { ...filter, support: 'unchecked' }))
      .map(c => c.id),
    ['event:der3'],
  )
})

test('an event row is a card of its own, counting its records', () => {
  const event = cards().at(-1)
  assert.deepEqual(
    [event.id, event.kind, event.cls, event.members, event.locs.length],
    ['event:der3', 'event', 'EVENT', 1, 3],
  )
})

test('a manifest rendered from another VCF is refused', () => {
  assert.throws(
    () =>
      buildCards({
        vcfText: VCF,
        sets: [
          {
            name: 't',
            labels: ['t'],
            rows: parseManifest(`${head}\nx.png\tchr1:1-2\t\t99\t\tok`),
          },
        ],
      }),
    /line 99 is not a record of this VCF/,
  )
})

const set = (name, rows) => ({ name, labels: [name], rows })

test('an image of another record is refused, in any set or context', () => {
  // a header line written after the render moves every record down one
  const [first, ...rest] = VCF.split('\n')
  const later = [first, '##added="later"', ...rest].join('\n')
  const only = line =>
    parseManifest(
      [head, TUMOR.split('\n').find(l => l.includes(`\t${line}\t`))].join('\n'),
    )
  assert.throws(
    () => buildCards({ vcfText: later, sets: [set('t', only(9))] }),
    /2_del.png shows chr1:8400-9772, and line 9 of this VCF is chr3:25000: .*different version/,
  )
  const good = set('t', only(9))
  const stale = parseManifest(`${head}\nw.png\tchr2:1-60000\t\t9\t\t\tok`)
  for (const other of [
    { sets: [good, set('n', stale)] },
    { sets: [good], contexts: [{ name: 'wide', rows: stale }] },
  ]) {
    assert.throws(
      () => buildCards({ vcfText: VCF, ...other }),
      /w.png shows chr2:1-60000/,
    )
  }
  // jb2export writes a contig's name in the header's case
  assert.equal(
    buildCards({
      vcfText: VCF,
      sets: [
        set('t', parseManifest(`${head}\nx.png\tCHR1:8400-9772\t\t9\t\t\tok`)),
      ],
    }).length,
    1,
  )
})

test('a caller’s TRA is a breakend and DUP:TANDEM a duplication', () => {
  assert.deepEqual(['TRA', 'DUP:TANDEM', 'CPX', undefined].map(svClass), [
    'BND',
    'DUP',
    'OTHER',
    'OTHER',
  ])
})

test('a deletion of two windows counts its split reads and its gapped reads', () => {
  const [del] = buildCards({
    vcfText: VCF,
    sets: [
      {
        name: 'tumor_normal',
        labels: ['tumor', 'normal'],
        rows: parseManifest(
          [
            'file\tlocs\tname\tline\tevent\tlinks\talt\tstatus',
            '2_del.png\tchr1:8400-9000 chr1:9100-9772\t\t9\t\t3,0\t4/56,0/59\tok',
          ].join('\n'),
        ),
      },
    ],
  })
  assert.deepEqual(del.lanes, [
    { label: 'tumor', split: 3, alt: 4, depth: 56, reads: 7 },
    { label: 'normal', split: 0, alt: 0, depth: 59, reads: 0 },
  ])
  assert.equal(del.support, 'sample')
  assert.match(toTsv([del], {}), /tumor=3\+4\/56;normal=0\+0\/59/)
})

test('a deletion no read spans counts its split reads alone', () => {
  const [del] = buildCards({
    vcfText: VCF,
    sets: [
      {
        name: 'tumor_normal',
        labels: ['tumor', 'normal'],
        rows: parseManifest(
          [
            'file\tlocs\tname\tline\tevent\tlinks\talt\tstatus',
            '2_del.png\tchr1:8400-9000 chr1:9100-9772\t\t9\t\t13,0\t0/0,0/28\tok',
          ].join('\n'),
        ),
      },
    ],
  })
  assert.deepEqual(del.lanes, [
    { label: 'tumor', split: 13, reads: 13 },
    { label: 'normal', split: 0, alt: 0, depth: 28, reads: 0 },
  ])
  assert.match(toTsv([del], {}), /tumor=13;normal=0\+0\/28/)
})

test('a link opens the view the manifest says the image was drawn in', () => {
  const view = {
    type: 'LinearGenomeView',
    assembly: 'hg38',
    loc: 'chr1:8900-9100 chr1:9300-9400',
    tracks: [{ trackId: 't', readConnections: 'arc', layoutOrder: 'split' }],
  }
  const rows = parseManifest(
    [
      'file\tlocs\tname\tline\tevent\tlinks\talt\tspec\tstatus',
      `2_del.png\tchr1:8900-9100 chr1:9300-9400\t\t9\t\t3\t\t${JSON.stringify(view)}\tok`,
      '3_ins.png\tchr1:4400-5600\tins1\t10\t\t\t\t\tfailed',
    ].join('\n'),
  )
  const [del, ins] = buildCards({
    vcfText: VCF,
    sets: [{ name: 't', labels: ['t'], rows }],
    link: liveLink({
      jbrowse: 'https://example.org/jb2/',
      config: 'https://example.org/c.json',
    }),
  })
  const [address, spec] = del.url.split('&session=spec-')
  assert.equal(
    address,
    'https://example.org/jb2/?config=https%3A%2F%2Fexample.org%2Fc.json',
  )
  assert.deepEqual(JSON.parse(decodeURIComponent(spec)), { views: [view] })
  // a row that never rendered reported no view
  assert.equal(ins.url, undefined)
})

test('the event filter keeps an event’s card beside its records', () => {
  const all = cards()
  const filter = {
    cls: 'all',
    event: 'der3',
    verdictFilter: 'all',
    q: '',
    verdicts: {},
  }
  assert.deepEqual(
    all.filter(c => matches(c, filter)).map(c => c.id),
    ['8', 'event:der3'],
  )
})

test('verdicts round-trip through the exported TSV', () => {
  const all = cards()
  const tsv = toTsv(all, { 8: 'real', 'event:der3': 'artifact' })
  const { changes, applied, unknown } = fromTsv(tsv, all)
  assert.deepEqual(
    [changes, applied, unknown],
    [{ 8: 'real', 'event:der3': 'artifact' }, 2, 0],
  )
})

test('a second reviewer’s file leaves the answers it has none for', () => {
  const all = cards()
  const theirs = fromTsv(toTsv(all, { 9: 'real' }, { 10: 'faint' }), all)
  assert.deepEqual(
    [
      mergeEdits({ 8: 'artifact', 9: 'unsure' }, theirs.changes),
      mergeEdits({ 8: 'check the normal' }, theirs.notes),
      theirs.applied,
      theirs.noted,
    ],
    [
      { 8: 'artifact', 9: 'real' },
      { 8: 'check the normal', 10: 'faint' },
      1,
      1,
    ],
  )
})

// one site split to a line per ALT, and two deletions from one base
const SPLIT = [
  '##fileformat=VCFv4.3',
  '##INFO=<ID=SVTYPE,Number=1,Type=String,Description="">',
  '##INFO=<ID=END,Number=1,Type=Integer,Description="">',
  '#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO',
  'chr1\t100\t.\tA\tG\t.\tPASS\t.',
  'chr1\t100\t.\tA\tT\t.\tPASS\t.',
  `chr1\t200\t.\tA\tA${'ACGT'.repeat(30)}C\t.\tPASS\t.`,
  `chr1\t200\t.\tA\tA${'ACGT'.repeat(30)}G\t.\tPASS\t.`,
  'chr1\t300\t.\tN\t<DEL>\t.\tPASS\tSVTYPE=DEL;END=400',
  'chr1\t300\t.\tN\t<DEL>\t.\tPASS\tSVTYPE=DEL;END=900',
]

function splitCards(vcfLines) {
  const rows = vcfLines.flatMap((l, i) =>
    l.startsWith('#') ? [] : [`${i}.png\tchr1:1-1000\t\t${i + 1}\t\t\tok`],
  )
  return buildCards({
    vcfText: vcfLines.join('\n'),
    sets: [
      {
        name: 't',
        labels: ['t'],
        rows: parseManifest([head, ...rows].join('\n')),
      },
    ],
  })
}

test('records at one position keep their own verdicts through a TSV', () => {
  const all = splitCards(SPLIT)
  const given = {
    5: 'real',
    6: 'artifact',
    7: 'real',
    8: 'artifact',
    9: 'real',
    10: 'artifact',
  }
  const tsv = toTsv(all, given)
  const back = fromTsv(tsv, all)
  assert.deepEqual([back.changes, back.unknown], [given, 0])
  // the ALT called an artifact is filtered out of the next callset
  const without = splitCards(SPLIT.filter(l => !l.includes('\tA\tT\t')))
  const next = fromTsv(tsv, without)
  assert.deepEqual(
    [next.changes?.[5], next.applied, next.unknown],
    ['real', 5, 1],
  )
  assert.ok(tsv.split('\n').every(l => l.length < 200))
})

test('a file from before the alleles column still finds its records', () => {
  const all = cards()
  const old = [
    'id\tline\tvcf_id\tchrom\tpos\tverdict\tnote',
    '80\t80\ta\tchr3\t25000\treal\t',
    'event:der3\t\t\t\t\tartifact\t',
  ].join('\n')
  assert.deepEqual(fromTsv(old, all).changes, {
    8: 'real',
    'event:der3': 'artifact',
  })
})

function withoutColumn(tsv, column) {
  const rows = tsv.split('\n').map(l => l.split('\t'))
  const at = rows[0].indexOf(column)
  return rows.map(f => f.toSpliced(at, 1).join('\t')).join('\n')
}

test('a file that cannot tell two records apart answers neither if one is gone', () => {
  const all = splitCards(SPLIT)
  const old = withoutColumn(
    toTsv(all, { 5: 'real', 6: 'artifact', 10: 'artifact' }),
    'alleles',
  )
  assert.deepEqual(fromTsv(old, all).changes, {
    5: 'real',
    6: 'artifact',
    10: 'artifact',
  })
  const fewer = splitCards(
    SPLIT.filter(l => !l.includes('\tA\tT\t') && !l.includes('END=900')),
  )
  const { changes, unknown } = fromTsv(old, fewer)
  // the 600 bp deletion's answer is not the 100 bp one's either
  assert.deepEqual([changes, unknown], [{}, 3])
})

test('an answer with no card, or that no button offers, is counted and not kept', () => {
  const all = cards()
  const rows = [
    'id\tchrom\tpos\tvcf_id\tverdict\tnote',
    'event:gone\t\t\t\treal\t',
    '8\tchr3\t25000\ta\tsupports\tkeep me',
  ].join('\n')
  const { changes, notes, applied, unknown, unoffered } = fromTsv(rows, all)
  assert.deepEqual(
    [changes, notes, applied, unknown, unoffered],
    [{}, { 8: 'keep me' }, 0, 1, 1],
  )
})

test('an event name met again elsewhere in the genome is another event', () => {
  const all = cards()
  const tsv = toTsv(all, { 'event:der3': 'artifact' })
  const moved = tsv.replaceAll(
    /^(event:der3\t.*?)chr3:\S+ \S+ \S+/gm,
    '$1chr7:1-9',
  )
  assert.notEqual(moved, tsv)
  const { changes, unknown } = fromTsv(moved, all)
  assert.deepEqual([changes, unknown], [{}, 1])
})

test('a verdict or note counts as unexported until an export or import holds it', () => {
  const all = cards()
  const exported = { verdicts: { 8: 'real' }, notes: {} }
  const now = {
    verdicts: { 8: 'artifact', 9: 'real', gone: 'real' },
    notes: { 'event:der3': 'check the normal' },
  }
  assert.equal(unexported(all, now, exported), 3)
  const imported = {
    verdicts: mergeEdits(exported.verdicts, { 8: 'artifact', 9: 'real' }),
    notes: mergeEdits(exported.notes, { 'event:der3': 'check the normal' }),
  }
  assert.equal(unexported(all, now, imported), 0)
  assert.deepEqual(mergeEdits({ 8: 'real', 9: 'real' }, { 8: null, 9: '' }), {})
})

// one header line more moves every record, and its manifest row, down one
const bump = manifest =>
  manifest.replaceAll(
    /^([^\t]+\t[^\t]+\t[^\t]*\t)(\d+)\t/gm,
    (_, before, line) => `${before}${Number(line) + 1}\t`,
  )

test('a verdict follows its record into a re-annotated callset', () => {
  const tsv = toTsv(cards(), { 8: 'real', 9: 'artifact' })
  const [headerLine, ...rest] = VCF.split('\n')
  const reannotated = buildCards({
    vcfText: [headerLine, '##SnpEffVersion="5.2"', ...rest].join('\n'),
    sets: [
      { name: 'tumor', labels: ['tumor'], rows: parseManifest(bump(TUMOR)) },
    ],
  })
  const { changes, unknown } = fromTsv(tsv, reannotated)
  const verdictOn = title =>
    changes?.[reannotated.find(c => c.title === title).id]
  assert.deepEqual(
    [verdictOn('a'), verdictOn('chr1:9,000'), verdictOn('ins1'), unknown],
    ['real', 'artifact', undefined, 0],
  )
})

test('sizes read in the unit a reviewer says them in', () => {
  assert.deepEqual([172, 6430, 4_500_000, undefined].map(sizeLabel), [
    '172 bp',
    '6.4 kb',
    '4.5 Mb',
    '',
  ])
})

const ANNOTATED = [
  '##fileformat=VCFv4.3',
  '##FILTER=<ID=Too_low_VAF,Description="Allele fraction inferred to be low">',
  '##INFO=<ID=SVTYPE,Number=1,Type=String,Description="Type of structural variant">',
  '##INFO=<ID=SVLEN,Number=1,Type=Integer,Description="Length difference">',
  '##INFO=<ID=SVINSSEQ,Number=1,Type=String,Description="Sequence of insertion">',
  `##INFO=<ID=ANN,Number=.,Type=String,Description="Functional annotations: 'Allele | Annotation | Annotation_Impact | Gene_Name | Gene_ID' ">`,
  '##FORMAT=<ID=AF,Number=1,Type=Float,Description="Allele frequency in the tumor BAM">',
  '##FORMAT=<ID=NAF,Number=1,Type=Float,Description="Allele frequency in the normal BAM">',
  '#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tT',
  'chr1\t100\tfus\tN\t]chr16:500]N\t.\tToo_low_VAF\tSVTYPE=BND;ANN=x|intron_variant|MODIFIER|FAR|g1,x|gene_fusion&frameshift_variant|HIGH|NUP93&UCK2|g2,x|gene_fusion|HIGH|NUP93&UCK2|g2\tAF:NAF\t0.04:0.01',
  `chr2\t200\tins\tN\t<INS>\t.\tPASS\tSVTYPE=INS;SVLEN=300;SVINSSEQ=${'ACGT'.repeat(75)}\tAF:NAF\t0.7:0`,
].join('\n')

function annotated() {
  return buildCards({
    vcfText: ANNOTATED,
    sets: [
      {
        name: 't',
        labels: ['t'],
        rows: parseManifest(
          `${head}\n1.png\tchr1:1-200 chr16:400-600\tfus\t10\t\t4\tok\n2.png\tchr2:1-400\tins\t11\t\t\tok`,
        ),
      },
    ],
  })
}

test('a card names the genes and effect of its highest-impact annotation', () => {
  const [fus, ins] = annotated()
  assert.deepEqual(
    [fus.genes, fus.effects, fus.impact],
    [['NUP93', 'UCK2'], ['gene fusion', 'frameshift variant'], 'HIGH'],
  )
  assert.deepEqual([ins.genes, ins.impact], [[], ''])
})

test('a card carries its sample columns and its INFO, long values clipped', () => {
  const [fus, ins] = annotated()
  assert.deepEqual(fus.samples, [
    {
      name: 'T',
      fields: [
        ['AF', 0.04],
        ['NAF', 0.01],
      ],
    },
  ])
  const seq = Object.fromEntries(ins.info).SVINSSEQ
  assert.match(seq, /^(ACGT){24}… \(300 characters\)$/)
})

test('the header’s descriptions come with the keys the cards print', () => {
  const described = describeKeys(ANNOTATED, annotated())
  assert.equal(
    described.FILTER.Too_low_VAF,
    'Allele fraction inferred to be low',
  )
  assert.equal(described.FORMAT.NAF, 'Allele frequency in the normal BAM')
  assert.equal(described.INFO.SVLEN, 'Length difference')
})

test('search takes every word, across genes, effects and loci', () => {
  const all = annotated()
  const found = q =>
    all.filter(c => matches(c, { q, verdicts: {} })).map(c => c.title)
  assert.deepEqual(found('uck2 fusion'), ['fus'])
  assert.deepEqual(found('chr2'), ['ins'])
  assert.deepEqual(found('uck2 chr2'), [])
  assert.deepEqual(
    all
      .filter(c => matches(c, { impact: 'HIGH', verdicts: {} }))
      .map(c => c.title),
    ['fus'],
  )
})

test('a callset sorts on any number its cards carry, the rest last', () => {
  const all = annotated()
  assert.deepEqual(
    sortOptions(all).map(([key]) => key),
    ['callset', 'size', 'reads', 'format:AF', 'format:NAF'],
  )
  const order = sort => sortCards(all, sort).map(c => c.title)
  assert.deepEqual(order('format:AF'), ['ins', 'fus'])
  assert.deepEqual(order('reads'), ['fus', 'ins'])
  assert.deepEqual(order('size'), ['ins', 'fus'])
  assert.deepEqual(order('callset'), ['fus', 'ins'])
})

test('the address carries what differs from a fresh page, and reads back', () => {
  assert.equal(toHash({}), '')
  const hash = toHash({
    cls: 'DEL',
    q: 'chr1 fusion',
    sort: 'size',
    card: '12',
  })
  assert.equal(hash, '#cls=DEL&q=chr1+fusion&sort=size&card=12')
  const back = fromHash(hash)
  assert.deepEqual(
    [back.cls, back.q, back.sort, back.card, back.view, back.support],
    ['DEL', 'chr1 fusion', 'size', '12', 'cards', 'all'],
  )
})

test('a note travels with its verdict through export and import', () => {
  const all = annotated()
  const tsv = toTsv(
    all,
    { 10: 'real' },
    { 10: 'clean\tfan', 11: 'homopolymer' },
  )
  const [headRow, first] = tsv.split('\n')
  assert.ok(
    headRow.endsWith('change\tsupporting_reads\tsupport\tverdict\tnote'),
  )
  assert.ok(first.endsWith('NUP93,UCK2\tHIGH\t\tt=4\tsample\treal\tclean fan'))
  const back = fromTsv(tsv, all)
  assert.deepEqual(back.changes, { 10: 'real' })
  assert.deepEqual(back.notes, { 10: 'clean fan', 11: 'homopolymer' })
})

test('an insertion with no SVLEN is as long as its SVINSLEN, never END - POS', () => {
  const vcfText = [
    '##fileformat=VCFv4.3',
    '##INFO=<ID=SVTYPE,Number=1,Type=String,Description="">',
    '##INFO=<ID=END,Number=1,Type=Integer,Description="">',
    '##INFO=<ID=SVINSLEN,Number=1,Type=Integer,Description="">',
    '#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO',
    'chr1\t100\ta\tN\t<INS>\t.\tPASS\tSVTYPE=INS;END=124;SVINSLEN=348',
    'chr1\t900\tb\tN\t<INS>\t.\tPASS\tSVTYPE=INS;END=902',
  ].join('\n')
  const rows = parseManifest(
    `${head}\na.png\tchr1:1-700\ta\t6\t\t\tok\nb.png\tchr1:300-1500\tb\t7\t\t\tok`,
  )
  assert.deepEqual(
    buildCards({ vcfText, sets: [{ name: 't', labels: ['t'], rows }] }).map(
      c => c.size,
    ),
    [348, undefined],
  )
})

// a small-variant callset: one panel a record, the reads with the ALT counted
const SMALL = [
  '##fileformat=VCFv4.3',
  '##FILTER=<ID=LowQual,Description="Low quality">',
  '##INFO=<ID=CLNSIG,Number=.,Type=String,Description="ClinVar significance">',
  '##INFO=<ID=H,Number=0,Type=Flag,Description="Found in one haplotype">',
  `##INFO=<ID=ANN,Number=.,Type=String,Description="Functional annotations: 'Allele | Annotation | Annotation_Impact | Gene_Name | Gene_ID | Feature_Type | Feature_ID | Transcript_BioType | Rank | HGVS.c | HGVS.p' ">`,
  '#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO',
  'chr7\t140753336\t13961\tA\tT\t21\tPASS\tH;CLNSIG=Pathogenic/Likely_pathogenic;ANN=T|missense_variant|MODERATE|BRAF|BRAF|transcript|NM_1|protein_coding|16/20|c.1919T>A|p.Val640Glu',
  'chr1\t500\t.\tACGT\tA\t9\tLowQual\tANN=A|intron_variant|MODIFIER|G1|G1|transcript|NM_2|protein_coding|1/2|c.5-3del|',
  `chr1\t900\t.\tA\tA${'C'.repeat(20)}\t9\tPASS\t.`,
  'chr1\t950\t.\tAC\tGT\t9\tPASS\t.',
].join('\n')

function small() {
  const altHead = 'file\tlocs\tname\tline\tevent\tlinks\talt\tstatus'
  return buildCards({
    vcfText: SMALL,
    facets: ['FILTER', 'CLNSIG', 'H'],
    sets: [
      {
        name: 'tumor_normal',
        labels: ['tumor', 'normal'],
        rows: parseManifest(
          [
            altHead,
            '1.png\tchr7:140753261-140753411\t13961\t7\t\t\t31/66,0/52\tok',
            '2.png\tchr1:425-578\t\t8\t\t\t4/30,3/28\tok',
            '3.png\tchr1:825-975\t\t9\t\t\t0/30,0/28\tok',
            '4.png\tchr1:875-1026\t\t10\t\t\t\tok',
          ].join('\n'),
        ),
      },
    ],
  })
}

test('a record with no SVTYPE is classed by the alleles it spells out', () => {
  assert.deepEqual(
    [
      smallVariantClass('A', 'T'),
      smallVariantClass('AC', 'GT'),
      smallVariantClass('ACGT', 'A'),
      smallVariantClass('A', 'ACC'),
      smallVariantClass('A', '<NON_REF>'),
    ],
    ['SNV', 'MNV', 'DEL', 'INS', 'OTHER'],
  )
  assert.deepEqual(
    small().map(c => [c.cls, c.size, c.alleles]),
    [
      ['SNV', undefined, 'A>T'],
      ['DEL', 3, 'ACGT>A'],
      ['INS', 20, 'A>ACCCCCCCCCCC…(21)'],
      ['MNV', undefined, 'AC>GT'],
    ],
  )
})

test('a small variant’s card says the protein change, else the coding one, else the alleles', () => {
  assert.deepEqual(
    small().map(c => [c.genes.join(), c.change]),
    [
      ['BRAF', 'p.Val640Glu'],
      ['G1', 'c.5-3del'],
      ['', 'A>ACCCCCCCCCCC…(21)'],
      ['', 'AC>GT'],
    ],
  )
})

test('a structural variant’s card has no change: its HGVS is not one', () => {
  const vcfText = [
    '##fileformat=VCFv4.3',
    '##INFO=<ID=SVTYPE,Number=1,Type=String,Description="">',
    `##INFO=<ID=ANN,Number=.,Type=String,Description="Functional annotations: 'Allele | Annotation | Annotation_Impact | Gene_Name | Gene_ID | Feature_Type | Feature_ID | Transcript_BioType | Rank | HGVS.c | HGVS.p' ">`,
    '#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO',
    'chr1\t100\tfus\tN\t]chr16:500]N\t.\tPASS\tSVTYPE=BND;ANN=x|gene_fusion|HIGH|NUP93&UCK2|g|transcript|NM_1|protein_coding|3/6|t(1%3B16)(%3B)(c.356+826)|t(1%3B16)(NM_012474.5:Arg119_Ter262%3BNM_001242796.2:Met1)',
  ].join('\n')
  const [fus] = buildCards({
    vcfText,
    sets: [
      {
        name: 't',
        labels: ['t'],
        rows: parseManifest(
          `${head}\n1.png\tchr1:1-200 chr16:400-600\tfus\t5\t\t4\tok`,
        ),
      },
    ],
  })
  assert.deepEqual([fus.genes, fus.change], [['NUP93', 'UCK2'], ''])
})

test('the reads with a one-panel record’s ALT are its lanes’ counts', () => {
  const [braf, del, ins, mnv] = small()
  assert.deepEqual(braf.lanes, [
    { label: 'tumor', alt: 31, depth: 66, reads: 31 },
    { label: 'normal', alt: 0, depth: 52, reads: 0 },
  ])
  assert.deepEqual(
    [braf.support, del.support, ins.support, mnv.support],
    ['sample', 'control', 'none', 'uncounted'],
  )
  assert.deepEqual(
    sortCards(small(), 'control').map(c => c.id),
    ['8', '7', '9', '10'],
  )
  assert.match(
    toTsv([braf], {}),
    /\tp\.Val640Glu\ttumor=31\/66;normal=0\/52\tsample\t/,
  )
})

test('a facet the header does not define is refused', () => {
  assert.throws(
    () =>
      buildCards({
        vcfText: VCF,
        sets: [{ name: 't', labels: ['t'], rows: parseManifest(TUMOR) }],
        facets: ['CLNSGI'],
      }),
    /--facet CLNSGI: neither the VCF header nor a record/,
  )
})

test('a facet is an INFO key or FILTER on the card, a filter, and part of the address', () => {
  const all = small()
  assert.deepEqual(all[0].facets, {
    FILTER: 'PASS',
    CLNSIG: 'Pathogenic/Likely_pathogenic',
    H: 'H',
  })
  assert.deepEqual(all[1].facets, { FILTER: 'LowQual' })
  const kept = filter =>
    all.filter(c => matches(c, { ...filter, verdicts: {} })).map(c => c.id)
  assert.deepEqual(kept({ 'facet:FILTER': 'LowQual' }), ['8'])
  assert.deepEqual(kept({ 'facet:CLNSIG': 'Pathogenic/Likely_pathogenic' }), [
    '7',
  ])
  assert.deepEqual(kept({ 'facet:CLNSIG': 'all', q: 'val640glu' }), ['7'])
  const hash = toHash({
    'facet:CLNSIG': 'Pathogenic/Likely_pathogenic',
    'facet:H': 'all',
  })
  assert.equal(hash, '#facet%3ACLNSIG=Pathogenic%2FLikely_pathogenic')
  assert.equal(fromHash(hash)['facet:CLNSIG'], 'Pathogenic/Likely_pathogenic')
})

// i_240's case: the caller counts 3 tumor reads and none in the normal, while
// jb2export's window takes in a germline insertion of the same size in both
const CALLER_COUNTED = [
  '##fileformat=VCFv4.3',
  '##FORMAT=<ID=AD,Number=R,Type=Integer,Description="Reads per allele">',
  '##FORMAT=<ID=NAD,Number=1,Type=Integer,Description="ALT reads in the normal">',
  '#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tTUMOR\tNORMAL',
  'chr1\t100\tins\tA\t<INS>\t.\tPASS\t.\tAD:NAD\t30,3:0\t40,0',
  'chr1\t900\tgerm\tA\tG\t.\tPASS\t.\tAD:NAD\t20,9:2\t18,7',
  'chr1\t5000\tbare\tA\tG\t.\tPASS\t.\t.\t.\t.',
].join('\n')

function callerCounted(support) {
  return buildCards({
    vcfText: CALLER_COUNTED,
    support: parseSupport(support),
    sets: [
      {
        name: 'r',
        labels: ['tumor', 'normal'],
        rows: parseManifest(
          [
            'file\tlocs\tname\tline\tevent\talt\tstatus',
            '1.png\tchr1:1-200\tins\t5\t\t32/35,42/48\tok',
            '2.png\tchr1:800-1000\tgerm\t6\t\t9/29,0/25\tok',
            '3.png\tchr1:4900-5100\tbare\t7\t\t0/30,0/30\tok',
          ].join('\n'),
        ),
      },
    ],
  })
}

test('--support groups the queue on the caller’s counts where a record has them', () => {
  assert.deepEqual(
    callerCounted('').map(c => c.support),
    ['control', 'sample', 'none'],
  )
  // a Number=R key's first value is the REF's reads, and a record with no
  // value keeps jb2export's count
  assert.deepEqual(
    callerCounted('AD,NAD').map(c => c.support),
    ['sample', 'control', 'none'],
  )
  assert.deepEqual(
    callerCounted('TUMOR:AD,NORMAL:AD').map(c => c.support),
    ['sample', 'control', 'none'],
  )
  // jb2export's counts stay on the card beside the caller's
  assert.deepEqual(
    callerCounted('AD,NAD')[0].lanes.map(l => l.reads),
    [32, 42],
  )
})

const germlineSupport = vcfText =>
  buildCards({
    vcfText,
    support: parseSupport('TUMOR:AD,NORMAL:AD'),
    sets: [
      {
        name: 'r',
        labels: ['r'],
        rows: parseManifest(
          [head, '1.png\tchr1:800-1000\tgerm\t6\t\t\tok'].join('\n'),
        ),
      },
    ],
  })[0].support

test('an AD declared Number=. still leads with the REF’s reads', () => {
  const loose = CALLER_COUNTED.replace('ID=AD,Number=R', 'ID=AD,Number=.')
  assert.equal(germlineSupport(loose.replace('18,7', '30,0')), 'sample')
  assert.equal(germlineSupport(loose), 'control')
  // a caller that leaves the REF's count out has still counted the ALT
  assert.equal(
    germlineSupport(CALLER_COUNTED.replace('18,7', '.,7')),
    'control',
  )
  assert.equal(
    germlineSupport(CALLER_COUNTED.replace('18,7', '.')),
    'unchecked',
  )
})

test('a control with no read at the site is not counted', () => {
  const loose = CALLER_COUNTED.replace('ID=AD,Number=R', 'ID=AD,Number=.')
  assert.equal(
    germlineSupport(CALLER_COUNTED.replace('18,7', '0,0')),
    'unchecked',
  )
  // split from a site of two ALTs with its counts left whole
  assert.equal(germlineSupport(loose.replace('18,7', '30,0,0')), 'sample')
})

test('a VCF says what --support can name: its samples and numeric FORMAT keys', () => {
  assert.deepEqual(supportChoices(CALLER_COUNTED), {
    samples: ['TUMOR', 'NORMAL'],
    keys: ['AD', 'NAD'],
  })
  // nanomonsv declares its counts Float
  const nanomonsv = [
    '##fileformat=VCFv4.3',
    '##FORMAT=<ID=GT,Number=1,Type=String,Description="Genotype">',
    '##FORMAT=<ID=AD,Number=1,Type=Float,Description="Alternate allele depth in the tumor BAM">',
    '##FORMAT=<ID=NAD,Number=1,Type=Float,Description="Alternate allele depth in the normal BAM">',
    '#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tCOLO829',
  ].join('\n')
  assert.deepEqual(supportChoices(nanomonsv), {
    samples: ['COLO829'],
    keys: ['AD', 'NAD'],
  })
})

test('--support refuses a key or a sample the VCF does not have', () => {
  assert.throws(() => callerCounted('DV'), /no FORMAT key DV/)
  assert.throws(
    () => callerCounted('BLOOD:AD'),
    /no sample column BLOOD, only TUMOR, NORMAL/,
  )
})

test('a context run joins each card on its line, uncounted, with its span', () => {
  const ZOOMED = [
    head,
    '1_a.png\tchr3:0-50000 chr10:33000-83000\ta\t8\tder3\t5\tok',
    '2_del.png\tchr1:0-60000\t\t9\t\t\tok',
  ].join('\n')
  const [bnd, del, ins] = buildCards({
    vcfText: VCF,
    sets: [{ name: 'tumor', labels: ['tumor'], rows: parseManifest(TUMOR) }],
    contexts: [{ name: 'context_wide', rows: parseManifest(ZOOMED) }],
  })
  assert.deepEqual(bnd.context, [
    {
      name: 'context_wide',
      src: 'img/context_wide/1_a.png',
      file: '1_a.png',
      status: 'ok',
      locs: ['chr3:0-50000', 'chr10:33000-83000'],
      bp: 100000,
    },
  ])
  assert.equal(del.context[0].bp, 60000)
  assert.equal(ins.context[0].status, 'absent')
  assert.deepEqual(
    bnd.lanes.map(l => l.label),
    ['tumor'],
  )
})
