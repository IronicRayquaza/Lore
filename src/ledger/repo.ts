// M4 LedgerRepo (Member A): the only code that reads or writes the ledger
// tables. Forge SQL has no foreign keys or multi-statement transactions, so
// this layer keeps the relationships, and callers write related rows within
// one request (decision + edge + valid_to for a supersession).
import { randomUUID } from 'node:crypto';
import {
  normalizeAlias,
  type ClassifiedBy,
  type Decision,
  type DecisionStatus,
  type Edge,
  type EdgeType,
  type Source,
  type SourceKind,
  type Subject,
} from '../../packages/schema';
import { forgeSql, placeholders, type SqlExecutor, type SqlParam } from './db';

// ---- Row shapes (snake_case, as stored) ----

interface SubjectRow {
  id: string;
  canonical_name: string;
  created_at: number | string;
}

interface AliasRow {
  alias: string;
  subject_id: string;
}

interface DecisionRow {
  id: string;
  subject_id: string;
  choice: string;
  rationale: string;
  quote: string;
  owner_ari: string | null;
  owner_name: string | null;
  confidence: number | string;
  status: DecisionStatus;
  valid_from: number | string;
  valid_to: number | string | null;
  created_at: number | string;
}

interface SourceRow {
  id: string;
  decision_id: string;
  ari: string;
  container_ari: string;
  kind: SourceKind;
  version: number | string | null;
  url: string;
  title: string | null;
}

interface EdgeRow {
  id: string;
  from_id: string;
  to_id: string;
  type: EdgeType;
  classified_by: ClassifiedBy;
  confidence: number | string;
  classified_at: number | string;
}

// ---- Inputs ----

export interface NewSource {
  ari: string;
  containerAri: string;
  kind: SourceKind;
  version: number | null;
  url: string;
  title: string | null;
}

export interface NewDecision {
  subjectId: string;
  choice: string;
  rationale: string;
  /** At most 280 characters; the extractor trims it. */
  quote: string;
  ownerAri: string | null;
  /** Owner's name as written in the source, when there is no account. */
  ownerName?: string | null;
  confidence: number;
  status: DecisionStatus;
  /** ISO timestamp of when the decision was made. */
  validFrom: string;
  source: NewSource;
}

export interface NewEdge {
  /** The newer decision. */
  fromId: string;
  /** The older decision. */
  toId: string;
  type: EdgeType;
  classifiedBy: ClassifiedBy;
  confidence: number;
}

/**
 * running: claimed. done: processed. skipped: nothing to extract.
 * deferred: waiting for the LLM to be enabled or the daily cap to reset.
 * failed: an error; retried like deferred.
 */
export type JobState = 'running' | 'done' | 'skipped' | 'deferred' | 'failed';

/**
 * What Lore made of a page version: it states decisions, it was read and
 * states none, or it couldn't be read or checked (fetch failed, extraction
 * failed or was put off, or every answer was dropped as unsupported).
 */
export type PageRevisionOutcome = 'stated' | 'empty' | 'unverified';
export interface PageRevision {
  /** The latest version Lore read (or tried to). */
  version: number;
  outcome: PageRevisionOutcome;
  /** The latest version Lore read successfully (stated or empty); null if none. */
  checkedVersion: number | null;
}

export interface JobRef {
  sourceAri: string;
  version: number;
}

export interface Conflict {
  edge: Edge;
  newer: Decision;
  older: Decision;
}

export interface LedgerRepoOptions {
  db?: SqlExecutor;
  newId?: () => string;
  now?: () => number;
}

const MAX_QUOTE = 280;
const STALE_RUNNING_MS = 15 * 60 * 1000;
const NOT_REJECTED = "status <> 'rejected'";

// ---- Conversions ----

const num = (v: number | string): number => (typeof v === 'string' ? Number(v) : v);
const iso = (ms: number | string): string => new Date(num(ms)).toISOString();

function toMs(timestamp: string): number {
  const ms = Date.parse(timestamp);
  if (Number.isNaN(ms)) throw new RangeError(`not an ISO timestamp: ${timestamp}`);
  return ms;
}

function toSource(row: SourceRow): Source {
  return {
    id: row.id,
    decisionId: row.decision_id,
    ari: row.ari,
    containerAri: row.container_ari,
    kind: row.kind,
    version: row.version === null ? null : num(row.version),
    url: row.url,
    title: row.title,
  };
}

function toEdge(row: EdgeRow): Edge {
  return {
    id: row.id,
    fromId: row.from_id,
    toId: row.to_id,
    type: row.type,
    classifiedBy: row.classified_by,
    confidence: num(row.confidence),
    at: iso(row.classified_at),
  };
}

export class LedgerRepo {
  private readonly db: SqlExecutor;
  private readonly newId: () => string;
  private readonly now: () => number;

  constructor(options: LedgerRepoOptions = {}) {
    this.db = options.db ?? forgeSql;
    this.newId = options.newId ?? randomUUID;
    this.now = options.now ?? Date.now;
  }

  // ---- Subjects and aliases ----

  /** Creates a subject; its canonical name is always one of its aliases. */
  async createSubject(canonicalName: string, aliases: string[] = []): Promise<Subject> {
    const name = canonicalName.trim();
    if (!name) throw new RangeError('canonicalName is empty');
    const id = this.newId();
    await this.db.execute(
      'INSERT INTO subjects (id, canonical_name, created_at) VALUES (?, ?, ?)',
      [id, name, this.now()],
    );
    for (const alias of new Set([name, ...aliases].map(normalizeAlias))) {
      if (alias) await this.addAlias(id, alias);
    }
    const subject = await this.getSubject(id);
    if (!subject) throw new Error(`subject ${id} vanished after insert`);
    return subject;
  }

  /** Adds an alias. Returns false if it already exists (on any subject). */
  async addAlias(subjectId: string, alias: string): Promise<boolean> {
    const normal = normalizeAlias(alias);
    if (!normal) return false;
    const affected = await this.db.execute(
      'INSERT IGNORE INTO subject_aliases (alias, subject_id, created_at) VALUES (?, ?, ?)',
      [normal, subjectId, this.now()],
    );
    return affected > 0;
  }

  async getSubject(id: string): Promise<Subject | null> {
    const [subject] = await this.loadSubjects('SELECT * FROM subjects WHERE id = ?', [id]);
    return subject ?? null;
  }

  /** Exact alias match after normalising the text. */
  async findSubjectByAlias(text: string): Promise<Subject | null> {
    const normal = normalizeAlias(text);
    if (!normal) return null;
    const [subject] = await this.loadSubjects(
      'SELECT s.* FROM subject_aliases a JOIN subjects s ON s.id = a.subject_id WHERE a.alias = ?',
      [normal],
    );
    return subject ?? null;
  }

  /** Subjects with an alias containing the keyword (M3 step 2). */
  async searchSubjects(keyword: string, limit = 20): Promise<Subject[]> {
    const normal = normalizeAlias(keyword).replace(/[\\%_]/g, (c) => `\\${c}`);
    if (!normal) return [];
    return this.loadSubjects(
      `SELECT s.* FROM subjects s WHERE s.id IN (
         SELECT a.subject_id FROM subject_aliases a WHERE a.alias LIKE ?
       ) ORDER BY s.canonical_name LIMIT ${clampLimit(limit)}`,
      [`%${normal}%`],
    );
  }

  /**
   * Moves everything from one subject onto another and removes the empty one
   * (two jobs can create the same subject at once). Decisions keep their history.
   */
  async mergeSubjects(keepId: string, dropId: string): Promise<void> {
    if (keepId === dropId) return;
    await this.db.execute('UPDATE decisions SET subject_id = ? WHERE subject_id = ?', [keepId, dropId]);
    await this.db.execute('UPDATE subject_aliases SET subject_id = ? WHERE subject_id = ?', [keepId, dropId]);
    await this.db.execute('DELETE FROM subjects WHERE id = ?', [dropId]);
  }

  /** When the newest subject was created (epoch ms), or 0 with none. */
  async newestSubjectAt(): Promise<number> {
    const rows = await this.db.select<{ t: number | string | null }>('SELECT MAX(created_at) AS t FROM subjects');
    return rows[0]?.t == null ? 0 : num(rows[0].t);
  }

  /** Everything in the ledger, for the dev export (eval, T20). */
  async exportAll(): Promise<{ subjects: Subject[]; decisions: Decision[]; edges: Edge[] }> {
    const subjects = await this.loadSubjects('SELECT * FROM subjects ORDER BY created_at');
    const decisions = await this.loadDecisions('SELECT * FROM decisions ORDER BY valid_from, created_at');
    const edges = (await this.db.select<EdgeRow>('SELECT * FROM decision_edges ORDER BY classified_at')).map(toEdge);
    return { subjects, decisions, edges };
  }

  /** Job counts by state, for the dev export. */
  async jobCounts(): Promise<Record<string, number>> {
    const rows = await this.db.select<{ state: string; n: number | string }>(
      "SELECT state, COUNT(*) AS n FROM jobs WHERE source_ari NOT LIKE 'pair:%' GROUP BY state",
    );
    return Object.fromEntries(rows.map((r) => [r.state, num(r.n)]));
  }

  /**
   * Dev only: undoes all labelling so reconcile can run again without
   * re-extracting. Removes edges and compared-pair markers, reopens closed
   * decisions and restores each status from its confidence (keeps rejected).
   */
  async resetLabels(goLiveConfidence: number): Promise<void> {
    await this.db.execute('DELETE FROM decision_edges');
    await this.db.execute("DELETE FROM jobs WHERE source_ari LIKE 'pair:%'");
    await this.db.execute('UPDATE decisions SET valid_to = NULL');
    await this.db.execute(
      `UPDATE decisions SET status = CASE WHEN confidence >= ? THEN 'confirmed' ELSE 'proposed' END
       WHERE status <> 'rejected'`,
      [goLiveConfidence],
    );
  }

  /** Dev only: empties every ledger table, so the next backfill starts clean. */
  async resetAll(): Promise<void> {
    for (const table of ['decision_edges', 'sources', 'decisions', 'subject_aliases', 'subjects', 'jobs', 'page_revisions']) {
      await this.db.execute(`DELETE FROM ${table}`);
    }
  }

  /**
   * Subjects with work for reconcile: two current decisions that were never
   * compared (no edge between them and no compared-pair marker, the same key
   * as reconcile's pairKey). Most recently changed first. A subject whose
   * pairs were all compared (a refinement or a dispute left standing) drops
   * out, so it can't hold a place in every sweep and starve the rest
   * (Astra R08; was: the first subjects by id with several current).
   */
  async subjectsToReconcile(limit = 50): Promise<string[]> {
    const rows = await this.db.select<{ subject_id: string; ca: number | string; cb: number | string }>(
      `SELECT a.subject_id AS subject_id, MAX(a.created_at) AS ca, MAX(b.created_at) AS cb
       FROM decisions a JOIN decisions b ON b.subject_id = a.subject_id AND a.id < b.id
       WHERE a.valid_to IS NULL AND b.valid_to IS NULL
         AND a.status <> 'rejected' AND b.status <> 'rejected'
         AND NOT EXISTS (
           SELECT 1 FROM decision_edges e
           WHERE (e.from_id = a.id AND e.to_id = b.id) OR (e.from_id = b.id AND e.to_id = a.id))
         AND NOT EXISTS (
           SELECT 1 FROM jobs j WHERE j.source_ari = CONCAT('pair:', a.id, ':', b.id) AND j.version = 0)
       GROUP BY a.subject_id`,
    );
    const changed = (r: { ca: number | string; cb: number | string }) => Math.max(num(r.ca), num(r.cb));
    return rows
      .sort((x, y) => changed(y) - changed(x) || x.subject_id.localeCompare(y.subject_id))
      .slice(0, clampLimit(limit))
      .map((r) => r.subject_id);
  }

  async listSubjects(limit = 200): Promise<Subject[]> {
    return this.loadSubjects(
      `SELECT * FROM subjects ORDER BY canonical_name LIMIT ${clampLimit(limit)}`,
    );
  }

  // ---- Decisions ----

  /** Inserts a decision and its source row. */
  async insertDecision(input: NewDecision): Promise<Decision> {
    if (input.quote.length > MAX_QUOTE) {
      throw new RangeError(`quote is ${input.quote.length} chars; max ${MAX_QUOTE}`);
    }
    if (!(input.confidence >= 0 && input.confidence <= 1)) {
      throw new RangeError(`confidence must be 0..1, got ${input.confidence}`);
    }
    const id = this.newId();
    const now = this.now();
    await this.db.execute(
      `INSERT INTO decisions
         (id, subject_id, choice, rationale, quote, owner_ari, owner_name, confidence, status, valid_from, valid_to, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      [
        id,
        input.subjectId,
        input.choice,
        input.rationale,
        input.quote,
        input.ownerAri,
        input.ownerName ?? null,
        input.confidence,
        input.status,
        toMs(input.validFrom),
        now,
      ],
    );
    await this.addSource(id, input.source);
    const decision = await this.getDecision(id);
    if (!decision) throw new Error(`decision ${id} vanished after insert`);
    return decision;
  }

  /** Adds another citation to an existing decision. */
  async addSource(decisionId: string, source: NewSource): Promise<void> {
    await this.db.execute(
      `INSERT INTO sources (id, decision_id, ari, container_ari, kind, version, url, title, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        this.newId(),
        decisionId,
        source.ari,
        source.containerAri,
        source.kind,
        source.version,
        source.url,
        source.title,
        this.now(),
      ],
    );
  }

  /** Whether any Jira citation links to this origin. */
  async hasJiraLinksFrom(origin: string): Promise<boolean> {
    const rows = await this.db.select<{ id: string }>(
      "SELECT id FROM sources WHERE kind = 'jira-comment' AND url LIKE ? LIMIT 1",
      [`${origin}/browse/%`],
    );
    return rows.length > 0;
  }

  /** Moves Jira citation links from one origin to another, keeping the rest of the link. */
  async moveJiraLinks(from: string, to: string): Promise<void> {
    await this.db.execute(
      "UPDATE sources SET url = REPLACE(url, ?, ?) WHERE kind = 'jira-comment' AND url LIKE ?",
      [`${from}/browse/`, `${to}/browse/`, `${from}/browse/%`],
    );
  }

  async getDecision(id: string): Promise<Decision | null> {
    const [decision] = await this.getDecisions([id]);
    return decision ?? null;
  }

  /** Decisions by id, in valid_from order. Missing ids are skipped. */
  async getDecisions(ids: string[]): Promise<Decision[]> {
    if (ids.length === 0) return [];
    return this.loadDecisions(
      `SELECT * FROM decisions WHERE id IN (${placeholders(ids.length)}) ORDER BY valid_from, created_at`,
      ids,
    );
  }

  /** Current decisions on a subject, newest first. */
  async current(subjectId: string): Promise<Decision[]> {
    return this.loadDecisions(
      `SELECT * FROM decisions
       WHERE subject_id = ? AND valid_to IS NULL AND ${NOT_REJECTED}
       ORDER BY valid_from DESC, created_at DESC`,
      [subjectId],
    );
  }

  /** Every decision on a subject, oldest first, with the edges between them. */
  async timeline(subjectId: string): Promise<{ decisions: Decision[]; edges: Edge[] }> {
    const decisions = await this.loadDecisions(
      'SELECT * FROM decisions WHERE subject_id = ? ORDER BY valid_from, created_at',
      [subjectId],
    );
    if (decisions.length === 0) return { decisions, edges: [] };
    const ids = decisions.map((d) => d.id);
    const list = placeholders(ids.length);
    const rows = await this.db.select<EdgeRow>(
      `SELECT * FROM decision_edges WHERE to_id IN (${list}) OR from_id IN (${list})
       ORDER BY classified_at`,
      [...ids, ...ids],
    );
    return { decisions, edges: rows.map(toEdge) };
  }

  /** Sets valid_to on a decision that is still open. Returns false if it was already closed. */
  async closeValidity(decisionId: string, validTo: string): Promise<boolean> {
    const affected = await this.db.execute(
      'UPDATE decisions SET valid_to = ? WHERE id = ? AND valid_to IS NULL',
      [toMs(validTo), decisionId],
    );
    return affected > 0;
  }

  /** Sets or clears valid_to (used to undo a review; normal flow uses closeValidity). */
  async setValidTo(decisionId: string, validTo: string | null): Promise<void> {
    await this.db.execute('UPDATE decisions SET valid_to = ? WHERE id = ?', [
      validTo === null ? null : toMs(validTo),
      decisionId,
    ]);
  }

  async deleteEdge(edgeId: string): Promise<void> {
    await this.db.execute('DELETE FROM decision_edges WHERE id = ?', [edgeId]);
  }

  async setStatus(decisionId: string, status: DecisionStatus): Promise<boolean> {
    const affected = await this.db.execute('UPDATE decisions SET status = ? WHERE id = ?', [
      status,
      decisionId,
    ]);
    return affected > 0;
  }

  /** Decisions cited from this content: the page/comment itself or anything inside it. */
  async decisionsForContent(ari: string): Promise<Decision[]> {
    return this.loadDecisions(
      `SELECT * FROM decisions WHERE id IN (
         SELECT decision_id FROM sources WHERE ari = ? OR container_ari = ?
       ) ORDER BY valid_from DESC, created_at DESC`,
      [ari, ari],
    );
  }

  /** Proposed decisions waiting for their owner, oldest first. */
  /** Proposed decisions, oldest first; `offset` pages through them in a stable order. */
  async pendingReview(limit = 25, offset = 0): Promise<Decision[]> {
    const skip = Math.max(0, Math.floor(Number.isFinite(offset) ? offset : 0));
    return this.loadDecisions(
      `SELECT * FROM decisions WHERE status = 'proposed'
       ORDER BY created_at, id LIMIT ${clampLimit(limit)} OFFSET ${skip}`,
    );
  }

  // ---- Edges ----

  async addEdge(input: NewEdge, id = this.newId()): Promise<Edge> {
    if (input.fromId === input.toId) throw new RangeError('an edge needs two different decisions');
    const edge: Edge = {
      id,
      fromId: input.fromId,
      toId: input.toId,
      type: input.type,
      classifiedBy: input.classifiedBy,
      confidence: input.confidence,
      at: new Date(this.now()).toISOString(),
    };
    await this.db.execute(
      `INSERT INTO decision_edges (id, from_id, to_id, type, classified_by, confidence, classified_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [edge.id, edge.fromId, edge.toId, edge.type, edge.classifiedBy, edge.confidence, toMs(edge.at)],
    );
    return edge;
  }

  /** Edges that start or end at any of these decisions. */
  async edgesTouching(ids: string[]): Promise<Edge[]> {
    if (ids.length === 0) return [];
    const list = placeholders(ids.length);
    const rows = await this.db.select<EdgeRow>(
      `SELECT * FROM decision_edges WHERE to_id IN (${list}) OR from_id IN (${list}) ORDER BY classified_at`,
      [...ids, ...ids],
    );
    return rows.map(toEdge);
  }

  /** The decision that superseded this one, if any (newest edge wins). */
  async supersededBy(decisionId: string): Promise<Decision | null> {
    // A rejected proposal never replaced anything, and a confirmed replacement
    // wins over one still in review.
    const rows = await this.db.select<EdgeRow>(
      `SELECT e.* FROM decision_edges e
       JOIN decisions d ON d.id = e.from_id
       WHERE e.to_id = ? AND e.type = 'SUPERSEDES' AND d.status <> 'rejected'
       ORDER BY CASE WHEN d.status = 'confirmed' THEN 0 ELSE 1 END, e.classified_at DESC
       LIMIT 1`,
      [decisionId],
    );
    return rows[0] ? this.getDecision(rows[0].from_id) : null;
  }

  /** Unresolved contradictions: CONTRADICTS edges whose two decisions are both still current. */
  async conflicts(): Promise<Conflict[]> {
    const rows = await this.db.select<EdgeRow>(
      `SELECT e.* FROM decision_edges e
       JOIN decisions n ON n.id = e.from_id
       JOIN decisions o ON o.id = e.to_id
       WHERE e.type = 'CONTRADICTS'
         AND n.valid_to IS NULL AND n.status <> 'rejected'
         AND o.valid_to IS NULL AND o.status <> 'rejected'
       ORDER BY e.classified_at`,
    );
    if (rows.length === 0) return [];
    const edges = rows.map(toEdge);
    const byId = new Map(
      (await this.getDecisions([...new Set(edges.flatMap((e) => [e.fromId, e.toId]))])).map((d) => [
        d.id,
        d,
      ]),
    );
    return edges.flatMap((edge) => {
      const newer = byId.get(edge.fromId);
      const older = byId.get(edge.toId);
      return newer && older ? [{ edge, newer, older }] : [];
    });
  }

  // ---- Page revisions (Astra re-audit R05) ----

  /**
   * Records what Lore made of a version of a page. Only moves forward: an
   * older version arriving late changes nothing, and the same version again
   * (a retry) replaces its outcome.
   */
  async recordPageRevision(pageAri: string, version: number, outcome: PageRevisionOutcome): Promise<void> {
    const now = this.now();
    const checked = outcome === 'unverified' ? null : version;
    const inserted = await this.db.execute(
      'INSERT IGNORE INTO page_revisions (page_ari, version, outcome, checked_version, updated_at) VALUES (?, ?, ?, ?, ?)',
      [pageAri, version, outcome, checked, now],
    );
    if (inserted > 0) return;
    // Publish both watermarks together. A check can advance checked_version
    // while a newer event remains unverified. Zero denotes an unknown page
    // version and may invalidate the badge without moving either watermark.
    await this.db.execute(
      `UPDATE page_revisions SET
         outcome = CASE WHEN version <= ? OR ? = 0 THEN ? ELSE outcome END,
         checked_version = CASE WHEN checked_version IS NULL OR checked_version < ? THEN ? ELSE checked_version END,
         version = CASE WHEN version < ? THEN ? ELSE version END,
         updated_at = ?
       WHERE page_ari = ?`,
      [version, version, outcome, checked, checked, version, version, now, pageAri],
    );
  }

  /** The latest version of a page Lore read, or null if none since R05. */
  async pageRevision(pageAri: string): Promise<PageRevision | null> {
    return (await this.pageRevisions([pageAri])).get(pageAri) ?? null;
  }

  /** Latest read versions for several pages at once (the Map, in one query). */
  async pageRevisions(pageAris: string[]): Promise<Map<string, PageRevision>> {
    const unique = [...new Set(pageAris)];
    if (unique.length === 0) return new Map();
    // A failed read must not look like a page with no revision history.
    const rows = await this.db.select<{
      page_ari: string;
      version: number | string;
      outcome: PageRevisionOutcome;
      checked_version: number | string | null;
    }>(
      `SELECT page_ari, version, outcome, checked_version FROM page_revisions
       WHERE page_ari IN (${placeholders(unique.length)})`,
      unique,
    );
    return new Map(
      rows.map((r) => [
        r.page_ari,
        {
          version: num(r.version),
          outcome: r.outcome,
          checkedVersion: r.checked_version === null ? null : num(r.checked_version),
        },
      ]),
    );
  }

  // ---- Jobs (ingest log, dedupe on source + version) ----

  /**
   * Claims a source version for processing. Returns false when it is already
   * claimed, running or finished, which is how M1 skips duplicate events.
   * Deferred and failed jobs can be claimed again. A null version is stored as 0.
   * Page refreshes may also reopen a finished job, never a live worker's claim.
   */
  async claimJob(sourceAri: string, version: number | null, refresh = false): Promise<boolean> {
    const now = this.now();
    const inserted = await this.db.execute(
      `INSERT IGNORE INTO jobs (id, source_ari, version, state, error, tokens_used, created_at, updated_at)
       VALUES (?, ?, ?, 'running', NULL, 0, ?, ?)`,
      [this.newId(), sourceAri, version ?? 0, now, now],
    );
    if (inserted > 0) return true;
    // Deferred and failed jobs retry; a job still "running" after 15 minutes
    // crashed (functions time out well before that), so it retries too.
    const reclaimed = await this.db.execute(
      `UPDATE jobs SET state = 'running', error = NULL, updated_at = ?
       WHERE source_ari = ? AND version = ?
         AND (state IN ('deferred', 'failed') OR (? = 1 AND state IN ('done', 'skipped'))
              OR (state = 'running' AND updated_at < ?))`,
      [now, sourceAri, version ?? 0, refresh ? 1 : 0, now - STALE_RUNNING_MS],
    );
    return reclaimed > 0;
  }

  /** Ingest jobs in a state, oldest first (used to requeue deferred, failed and stuck work). */
  async listJobs(state: JobState, limit = 50, olderThanMs = 0): Promise<JobRef[]> {
    const rows = await this.db.select<{ source_ari: string; version: number | string }>(
      `SELECT source_ari, version FROM jobs
       WHERE state = ? AND source_ari NOT LIKE 'pair:%' AND updated_at <= ?
       ORDER BY created_at LIMIT ${clampLimit(limit)}`,
      [state, this.now() - olderThanMs],
    );
    return rows.map((r) => ({ sourceAri: r.source_ari, version: num(r.version) }));
  }

  async jobState(sourceAri: string, version: number | null): Promise<JobState | null> {
    const rows = await this.db.select<{ state: JobState }>(
      'SELECT state FROM jobs WHERE source_ari = ? AND version = ?',
      [sourceAri, version ?? 0],
    );
    return rows[0]?.state ?? null;
  }

  async finishJob(
    sourceAri: string,
    version: number | null,
    result: { state: Exclude<JobState, 'running'>; tokensUsed?: number; error?: string },
  ): Promise<void> {
    await this.db.execute(
      `UPDATE jobs SET state = ?, error = ?, tokens_used = tokens_used + ?, updated_at = ?
       WHERE source_ari = ? AND version = ?`,
      [
        result.state,
        result.error ?? null,
        result.tokensUsed ?? 0,
        this.now(),
        sourceAri,
        version ?? 0,
      ],
    );
  }

  // ---- Loaders ----

  private async loadSubjects(query: string, params: SqlParam[] = []): Promise<Subject[]> {
    const rows = await this.db.select<SubjectRow>(query, params);
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const aliasRows = await this.db.select<AliasRow>(
      `SELECT alias, subject_id FROM subject_aliases WHERE subject_id IN (${placeholders(ids.length)})
       ORDER BY alias`,
      ids,
    );
    return rows.map((row) => ({
      id: row.id,
      canonicalName: row.canonical_name,
      aliases: aliasRows.filter((a) => a.subject_id === row.id).map((a) => a.alias),
      createdAt: iso(row.created_at),
    }));
  }

  private async loadDecisions(query: string, params: SqlParam[] = []): Promise<Decision[]> {
    const rows = await this.db.select<DecisionRow>(query, params);
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const sourceRows = await this.db.select<SourceRow>(
      `SELECT * FROM sources WHERE decision_id IN (${placeholders(ids.length)}) ORDER BY created_at`,
      ids,
    );
    return rows.map((row) => ({
      id: row.id,
      subjectId: row.subject_id,
      choice: row.choice,
      rationale: row.rationale,
      quote: row.quote,
      ownerAri: row.owner_ari,
      ownerName: row.owner_name ?? null,
      confidence: num(row.confidence),
      status: row.status,
      validFrom: iso(row.valid_from),
      validTo: row.valid_to === null ? null : iso(row.valid_to),
      createdAt: iso(row.created_at),
      sources: sourceRows.filter((s) => s.decision_id === row.id).map(toSource),
    }));
  }
}

/** LIMIT can't be a bound parameter everywhere, so it is inlined from a safe integer. */
function clampLimit(limit: number): number {
  return Math.max(1, Math.min(500, Math.floor(Number.isFinite(limit) ? limit : 1)));
}
