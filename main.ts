// Token launch radar: entrypoint (Node 22+, standard library only).
//
// Reads /input/snapshot.json (or --input <file|dir>), builds the radar with lib/model.ts, checks the board against
// the gate's shape, writes /output/board.json and /output/data.js, copies dashboard/ and screenshots/ next to them,
// and writes /output/dossier.json last with the vendored make.fun library.
// Locally, MAKEFUN_OUTPUT_DIR (or --output) stands in for /output:
//   mkdir out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <kit>/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRadar, gateIssue, type Snapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const root = fileURLToPath(new URL('.', import.meta.url));
const PLAIN = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function option(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] !== undefined) return process.argv[i + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq ? eq.slice(name.length + 3) : fallback;
}

function fail(message: string, code = 1): never {
  process.stderr.write(`radar: ${message}\n`);
  process.exit(code);
}

const input = option('input', '/input');
const snapshotPath = input.endsWith('.json') ? input : join(input, 'snapshot.json');
if (!existsSync(snapshotPath)) fail(`no snapshot at ${snapshotPath}`, 2);
const outDir = option('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snap = JSON.parse(readFileSync(snapshotPath, 'utf8')) as Snapshot;
if (!Array.isArray(snap.protocols) || !Array.isArray(snap.watchlist) || typeof snap.as_of !== 'string') fail('the snapshot lacks protocols, watchlist or as_of');

const radar = buildRadar(snap);
const issue = gateIssue(radar.rows, snap);
if (issue) fail(`the board would fail the gate: ${issue}`);

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ as_of: snap.as_of, stats: radar.stats, rows: radar.rows })}\n`);

// The page's data: the same rows, plus the traded reference population for the "Already trading" view.
writeFileSync(join(outDir, 'data.js'), `window.RADAR=${JSON.stringify({ stats: radar.stats, rows: radar.rows, traded: radar.traded })};\n`);

function copyDir(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  rmSync(to, { recursive: true, force: true }); // stale files would end up in the dossier
  mkdirSync(to, { recursive: true });
  const names: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.') || !statSync(join(from, name)).isFile()) continue;
    if (!PLAIN.test(name)) fail(`${from}/${name}: names are letters, digits and . _ -`);
    copyFileSync(join(from, name), join(to, name));
    names.push(name);
  }
  return names;
}

const pageFiles = copyDir(join(root, 'dashboard'), join(outDir, 'dashboard'));
if (!pageFiles.includes('index.html')) fail('dashboard/ has no index.html');
const shots = copyDir(join(root, 'screenshots'), join(outDir, 'screenshots'));
if (shots.length < 3 || shots.length > 4) fail(`screenshots/ holds ${shots.length} images; the gate takes 3 or 4`);

writeFileSync(
  join(outDir, 'dossier.json'),
  buildDossier(outDir, { text_max_bytes: 65_536, screenshots: { max: 4, max_bytes: 524_288 }, dashboard: { max_files: 400, max_bytes: 4_194_304 } }),
);

const s = radar.stats as Record<string, any>;
process.stdout.write(
  [
    `radar: ${s.protocols} protocols; ${s.rule_rows} records-no-token candidates by rule (+${s.added_from_watchlist.length} from the watchlist) = ${s.board_rows} rows; ${s.reference} traded as reference`,
    `radar: curve ln(mcap/tvl) = ${s.fit.a.toFixed(3)} + ${s.fit.b.toFixed(3)} log10(tvl), n ${s.fit.n}, residual SD ${s.fit.sd}, range x${s.fit.low}-x${s.fit.high}`,
    `radar: leave-one-out median |log error|: curve ${s.loo.curve}, +category offsets ${s.loo.category}, +look-alikes ${s.loo.lookalike}`,
    `radar: outlier gate S >= ${s.s_threshold}: ${s.outliers} flagged; name gate cos >= ${s.name_threshold}: ${s.links} linked; high conviction ${s.high_conviction}; age unknown ${s.age_unknown}`,
    `radar: top ${radar.rows.slice(0, 5).map((r) => `${r.rank} ${r.name} $${(r.implied_value_usd / 1e6).toFixed(0)}M`).join(', ')}; lowest watchlist rank ${s.lowest_watch_rank}`,
    `radar: wrote board.json, data.js, dashboard (${pageFiles.length} files), screenshots (${shots.length}) and dossier.json to ${outDir}`,
  ].join('\n') + '\n',
);
