// T13 eval (Member B): scores the engine's ledger against expected.json.
// See seed/README.md for how to get the two input files.
//
//   node seed/eval.ts                         score seed/recorded/, if it exists
//   node seed/eval.ts ledger.json ids.json    score these files instead
//   add --strict                              exit 1 when a target is missed
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Decision, Edge } from '../packages/schema';
import type { Expected, SeedResult } from './seed';
import expectedJson from './expected.json' with { type: 'json' };
import story from './story.json' with { type: 'json' };

const EXPECTED = expectedJson as Expected;
const DATES = new Map(story.items.map((i) => [i.id, i.date]));

/** The engine's output, in contract-v1 shapes. */
export interface LedgerDump {
  decisions: Decision[];
  edges: Edge[];
}

export interface Score {
  right: number;
  /** How many the engine produced. */
  found: number;
  /** How many there should be. */
  wanted: number;
}

export interface Report {
  /** M2: decisions found in the right page or comment with the right choice. */
  extraction: Score;
  /** M3: pairs of decisions put on the same subject. */
  subjects: Score;
  /** M3: edges with the right two decisions and the right type. */
  relations: Score;
  supersessions: Score;
  /** Reaffirmations that got a different label. Missing ones aren't counted here. */
  mislabelledReaffirmations: number;
  /** Right decisions whose validFrom is the date stated in the text. */
  dates: { right: number; of: number };
  mistakes: string[];
}

export const precision = (s: Score) => (s.found ? s.right / s.found : 1);
export const recall = (s: Score) => (s.wanted ? s.right / s.wanted : 1);

export function evaluate(ledger: LedgerDump, ids: SeedResult, expected = EXPECTED): Report {
  const mistakes: string[] = [];

  // Page and comment ids are separate number ranges, so the kind is part of the key.
  const itemBySource = new Map(
    Object.entries(ids.items).map(([item, made]) => [`${made.type}/${made.id}`, item]),
  );
  function itemOf(decision: Decision): string | undefined {
    for (const s of decision.sources) {
      const type = s.kind === 'confluence-page' ? 'page' : 'comment';
      const item = itemBySource.get(`${type}/${s.ari.split('/').at(-1)}`);
      if (item) return item;
    }
    return undefined;
  }

  // Decisions from content that isn't seed data are ignored, not counted as wrong.
  const seeded = ledger.decisions.flatMap((decision) => {
    const item = decision.status === 'rejected' ? undefined : itemOf(decision);
    return item ? [{ decision, item }] : [];
  });

  // M2: one decision per item counts as right; everything else is extra.
  const match = new Map<string, Decision>();
  const itemById = new Map<string, string>();
  for (const { decision, item } of seeded) {
    const want = expected[item];
    if (!want) {
      mistakes.push(`${item}: not a decision, but got "${decision.choice}"`);
    } else if (!new RegExp(`\\b(?:${want.mention})`, 'i').test(decision.choice)) {
      mistakes.push(`${item}: wanted "${want.choice}", got "${decision.choice}"`);
    } else if (match.has(item)) {
      mistakes.push(`${item}: extra decision "${decision.choice}"`);
    } else {
      match.set(item, decision);
      itemById.set(decision.id, item);
    }
  }
  const wantedItems = Object.keys(expected).filter((id) => expected[id]);
  for (const id of wantedItems) if (!match.has(id)) mistakes.push(`${id}: decision missed`);
  const extraction = { right: match.size, found: seeded.length, wanted: wantedItems.length };

  // M3 subjects: names may differ from ours, so compare which decisions share one.
  const subjects: Score = { right: 0, found: 0, wanted: 0 };
  const matched = [...match.keys()];
  matched.forEach((a, i) => {
    for (const b of matched.slice(i + 1)) {
      const want = expected[a]!.subject === expected[b]!.subject;
      const got = match.get(a)!.subjectId === match.get(b)!.subjectId;
      if (want) subjects.wanted++;
      if (got) subjects.found++;
      if (want && got) subjects.right++;
      else if (want) mistakes.push(`${a} and ${b}: should share a subject`);
      else if (got) mistakes.push(`${a} and ${b}: should not share a subject`);
    }
  });

  // M3 relations. A wanted edge still counts when its decision was missed.
  const wantedEdges = new Map<string, string>(
    wantedItems.flatMap((id) => {
      const { target, relation } = expected[id]!;
      return target ? [[`${id} > ${target}`, relation.toUpperCase()] as [string, string]] : [];
    }),
  );
  const relations: Score = { right: 0, found: 0, wanted: wantedEdges.size };
  const supersessions: Score = {
    right: 0,
    found: 0,
    wanted: [...wantedEdges.values()].filter((t) => t === 'SUPERSEDES').length,
  };
  let mislabelledReaffirmations = 0;
  const seen = new Set<string>();
  const rightPairs = new Set<string>();
  for (const edge of ledger.edges) {
    const from = itemById.get(edge.fromId);
    const to = itemById.get(edge.toId);
    if (!from || !to) continue;
    const pair = `${from} > ${to}`;
    if (seen.has(`${pair} ${edge.type}`)) continue;
    seen.add(`${pair} ${edge.type}`);
    const want = wantedEdges.get(pair);
    const right = want === edge.type;
    relations.found++;
    if (edge.type === 'SUPERSEDES') supersessions.found++;
    if (right) {
      relations.right++;
      rightPairs.add(pair);
      if (edge.type === 'SUPERSEDES') supersessions.right++;
    } else {
      if (want === 'REAFFIRMS') mislabelledReaffirmations++;
      mistakes.push(`${pair}: ${want ? `wanted ${want}` : 'no link wanted'}, got ${edge.type}`);
    }
  }
  for (const [pair, want] of wantedEdges) {
    if (!rightPairs.has(pair) && ![...seen].some((s) => s.startsWith(`${pair} `))) {
      mistakes.push(`${pair}: ${want} missed`);
    }
  }

  let datesRight = 0;
  for (const [item, decision] of match) {
    if (decision.validFrom.slice(0, 10) === DATES.get(item)) datesRight++;
    else mistakes.push(`${item}: dated ${decision.validFrom.slice(0, 10)}, not ${DATES.get(item)}`);
  }

  return {
    extraction,
    subjects,
    relations,
    supersessions,
    mislabelledReaffirmations,
    dates: { right: datesRight, of: match.size },
    mistakes,
  };
}

/** The targets from the milestone plan; returns the ones that were missed. */
export function missedTargets(r: Report): string[] {
  const missed: string[] = [];
  if (r.extraction.found === 0) missed.push('no seeded decisions found');
  if (precision(r.extraction) < 0.8) missed.push('extraction precision is under 80%');
  if (r.supersessions.right < r.supersessions.wanted) missed.push('a supersession was missed');
  if (r.mislabelledReaffirmations > 0) missed.push('a reaffirmation was mislabelled');
  return missed;
}

export function format(r: Report): string {
  const row = (name: string, s: Score) => {
    const pct = (n: number) => `${Math.round(n * 100)}%`.padStart(4);
    return `${name.padEnd(16)} precision ${pct(precision(s))}   recall ${pct(recall(s))}   (${s.right} right, ${s.found} found, ${s.wanted} wanted)`;
  };
  return [
    row('M2 extraction', r.extraction),
    row('M3 subjects', r.subjects),
    row('M3 relations', r.relations),
    row('  supersedes', r.supersessions),
    `Reaffirmations mislabelled: ${r.mislabelledReaffirmations}`,
    `Dates right: ${r.dates.right} of ${r.dates.of}`,
    ...(r.mistakes.length ? ['', 'Mistakes:', ...r.mistakes.map((m) => `  ${m}`)] : []),
  ].join('\n');
}

// ---- Command line ----

function main(args: string[]): void {
  const strict = args.includes('--strict');
  const files = args.filter((a) => a !== '--strict');
  if (files.some((f) => f.startsWith('--')) || (files.length !== 0 && files.length !== 2)) {
    throw new Error('Usage: node seed/eval.ts [ledger.json ids.json] [--strict]');
  }
  const recorded = (name: string) => fileURLToPath(new URL(`./recorded/${name}`, import.meta.url));
  const [ledgerFile, idsFile] = files.length ? files : [recorded('ledger.json'), recorded('ids.json')];
  if (!files.length && !existsSync(ledgerFile)) {
    console.log('Nothing to score yet: seed/recorded/ledger.json does not exist (see seed/README.md).');
    if (strict) process.exitCode = 1;
    return;
  }
  const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
  const report = evaluate(read(ledgerFile) as LedgerDump, read(idsFile) as SeedResult);
  console.log(format(report));
  const missed = missedTargets(report);
  console.log(missed.length ? `\nTargets missed: ${missed.join('; ')}` : '\nAll targets met.');
  if (strict && missed.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
