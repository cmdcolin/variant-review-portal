import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import zlib from 'node:zlib'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'variant-review-cli-'))
after(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function run(bin, args) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, '../bin', bin), ...args],
    { encoding: 'utf8', cwd: dir },
  )
  return { status, stdout, stderr }
}

const write = (name, content) => {
  fs.writeFileSync(path.join(dir, name), content)
  return name
}

test('a mistake on the command line is one line, not a stack', () => {
  const vcf = write('empty.vcf', '#CHROM\tPOS\n')
  const config = write('broken.json', '{')
  for (const [bin, args, said] of /** @type {[string, string[], RegExp][]} */ ([
    ['make-portal.mjs', ['--nope'], /^variant-review-portal: Unknown option/],
    ['trio-sites.mjs', ['--out'], /^variant-review-trio-sites: .*--out/],
    ['slice-reads.mjs', ['stray'], /^variant-review-slice: Unexpected arg/],
    [
      'trio-sites.mjs',
      ['--vcf', vcf, '--pedigree', 'gone.ped', '--out', 'o.vcf'],
      /^variant-review-trio-sites: no such file: gone.ped$/m,
    ],
    [
      'slice-reads.mjs',
      ['--vcf', vcf, '--config', config, '--tracks', 't', '--out', 'o'],
      /^variant-review-slice: --config broken.json: /,
    ],
  ])) {
    const { status, stderr } = run(bin, args)
    assert.equal(status, 1)
    assert.match(stderr, said)
    assert.doesNotMatch(stderr, /^\s+at /m)
  }
})

test('trio-sites reads a VCF longer than a chunk, with CRLF line ends', () => {
  const head = [
    '##fileformat=VCFv4.2',
    '#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tdad\tmom\tkid',
  ]
  const records = Array.from({ length: 60_000 }, (_, i) =>
    [1, i + 1, '.', 'A', 'G', '.', 'PASS', `DP=${i}`, 'GT', '0/0', '0/0']
      .concat(i % 20_000 === 7 ? '0/1' : '0/0')
      .join('\t'),
  )
  write('trio.vcf.gz', zlib.gzipSync([...head, ...records, ''].join('\r\n')))
  write('family.fam', 'f kid dad mom 2 0\nf dad 0 0 1 0\nf mom 0 0 2 0\n')
  const args = [
    '--vcf',
    'trio.vcf.gz',
    '--pedigree',
    'family.fam',
    '--out',
    's',
  ]
  const { status, stderr } = run('trio-sites.mjs', args)
  assert.equal(status, 0, stderr)
  assert.match(stderr, /De novo candidate 3, Consistent 59997. Wrote 3 sites/)
  const lines = fs.readFileSync(path.join(dir, 's'), 'utf8').split('\n')
  assert.deepEqual(lines.slice(0, 2), head)
  assert.deepEqual(
    lines.slice(2, -1).map(l => l.split('\t')[1]),
    ['8', '20008', '40008'],
  )
  // a run that finds nothing leaves the last one's file as it was
  assert.equal(run('trio-sites.mjs', [...args, '--region', 'chr1']).status, 1)
  assert.equal(fs.readFileSync(path.join(dir, 's'), 'utf8'), lines.join('\n'))
  assert.ok(!fs.existsSync(path.join(dir, 's.partial')))
  // in and out of pipes
  const piped = spawnSync(
    'bash',
    [
      '-c',
      '"$0" "$1" --vcf <(cat trio.vcf.gz) --pedigree family.fam --out >(cat > p); wait; sleep 0.3',
      process.execPath,
      path.join(import.meta.dirname, '../bin/trio-sites.mjs'),
    ],
    { encoding: 'utf8', cwd: dir },
  )
  assert.equal(piped.status, 0, piped.stderr)
  assert.equal(fs.readFileSync(path.join(dir, 'p'), 'utf8'), lines.join('\n'))
  const redirected = spawnSync(
    'bash',
    [
      '-c',
      '"$0" "$1" --vcf trio.vcf.gz --pedigree family.fam --out /dev/stdout > r',
      process.execPath,
      path.join(import.meta.dirname, '../bin/trio-sites.mjs'),
    ],
    { encoding: 'utf8', cwd: dir },
  )
  assert.equal(redirected.status, 0, redirected.stderr)
  assert.equal(fs.readFileSync(path.join(dir, 'r'), 'utf8'), lines.join('\n'))
  // cut short, it is no VCF to report on
  const whole = fs.readFileSync(path.join(dir, 'trio.vcf.gz'))
  write('trio.vcf.gz', whole.subarray(0, whole.length / 2))
  const cut = run('trio-sites.mjs', args)
  assert.equal(cut.status, 1)
  assert.match(
    cut.stderr,
    /^variant-review-trio-sites: trio.vcf.gz: unexpected/,
  )
})

test('a VCF too large to hold is turned away by size, without reading it', () => {
  fs.mkdirSync(path.join(dir, 'reads'))
  write('reads/manifest.tsv', 'file\tlocs\tname\tline\tevent\tstatus\n')
  fs.closeSync(fs.openSync(path.join(dir, 'huge.vcf'), 'w'))
  // sparse: the size is all it has
  fs.truncateSync(path.join(dir, 'huge.vcf'), 2 ** 31 + 1)
  const args = '--vcf huge.vcf --images reads --support AD --out portal'
  const { status, stderr } = run('make-portal.mjs', args.split(' '))
  assert.equal(status, 1)
  assert.match(stderr, /^variant-review-portal: huge.vcf is too large/)
})
