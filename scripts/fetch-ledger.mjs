// Reassembles a ledger export from `forge logs` (Member A, T20).
//   forge logs -e development -n 5000 --since 30m > logs.txt
//   node scripts/fetch-ledger.mjs logs.txt <nonce> seed/recorded/ledger.json
import { Buffer } from 'node:buffer';
import console from 'node:console';
import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';

const [logFile, nonce, outFile] = process.argv.slice(2);
if (!logFile || !nonce || !outFile) {
  console.error('Usage: node scripts/fetch-ledger.mjs <logs.txt> <nonce> <out.json>');
  process.exit(1);
}
const re = new RegExp(`LEDGER-EXPORT ${nonce} (\\d+)/(\\d+) (\\S+)`);
const parts = new Map();
let total = 0;
for (const line of readFileSync(logFile, 'utf8').split(/\r?\n/)) {
  const m = re.exec(line);
  if (!m) continue;
  parts.set(Number(m[1]), m[3]);
  total = Number(m[2]);
}
if (!total || parts.size !== total) {
  console.error(`Found ${parts.size} of ${total || '?'} chunks for ${nonce}; fetch more logs and retry.`);
  process.exit(1);
}
const json = Buffer.from([...Array(total).keys()].map((i) => parts.get(i + 1)).join(''), 'base64').toString('utf8');
const dump = JSON.parse(json);
writeFileSync(outFile, JSON.stringify({ decisions: dump.decisions, edges: dump.edges }, null, 2));
console.log(`Wrote ${outFile}: ${dump.decisions.length} decisions, ${dump.edges.length} edges, ${dump.subjects.length} subjects; jobs ${JSON.stringify(dump.jobs)}`);
