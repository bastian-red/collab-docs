/**
 * The durable half of the sync server.
 *
 * Four hooks, and the order between them is the design:
 *
 *   onLoadDocument     apply the checkpoint, replay the log
 *   (Hocuspocus attaches its own update listener here -- hocuspocus-server.esm.js:1487)
 *   afterLoadDocument  attach OUR listener, so the replay is not re-appended
 *   document.on(update) append, synchronously issued, never debounced
 *   onStoreDocument    compact if due, cut a version if due
 *
 * `@hocuspocus/extension-database` is deliberately not used: its `store` hook is
 * the debounced write that docs/SPECS.md section 3.1 exists to avoid, and its
 * `fetch` hook has no room for a log replay.
 */
import { isUnavailable } from '@docs/db';
import type { CompactionPolicy, DocumentRepository } from '@docs/doc-store';
import {
  LOAD_ORIGIN,
  documentFingerprint,
  encodeState,
  loadDocument,
  planCompaction,
  shouldCompact,
} from '@docs/doc-store';
import {
  kindFor,
  nextVersionNumber,
  planPrune,
  shouldCutVersion,
  type LastVersion,
  type VersionPolicy,
} from '@docs/versioning';
import type {
  Extension,
  Hocuspocus,
  afterLoadDocumentPayload,
  onLoadDocumentPayload,
  onStoreDocumentPayload,
} from '@hocuspocus/server';
import { isTransactionOrigin } from '@hocuspocus/server';
import type * as Y from 'yjs';

import { assertDocumentCeiling } from './limits.js';

/** What a freshly written version row is, for a caller that has to answer with it. */
export interface CreatedVersion {
  readonly id: string;
  readonly createdAt: Date;
}

/** The version-history reads and writes this extension needs, kept off the doc-store port. */
export interface VersionStore {
  lastVersion(documentId: string): Promise<(LastVersion & { n: number }) | null>;
  /**
   * Returns the row it wrote.
   *
   * The automatic path throws the answer away -- nothing is waiting on it. The
   * manual one is an HTTP request whose response is the version, and reading it
   * back with a second query would be a second chance to read a different row:
   * two people can cut a version in the same millisecond, and `n` is the only
   * column that separates them.
   */
  createVersion(input: {
    documentId: string;
    n: number;
    state: Uint8Array;
    kind: 'AUTO' | 'MANUAL';
    label: string | null;
    authorId: string | null;
  }): Promise<CreatedVersion>;
  listForPrune(
    documentId: string,
  ): Promise<Array<{ id: string; n: number; kind: 'AUTO' | 'MANUAL' }>>;
  deleteVersions(ids: readonly string[]): Promise<void>;
}

export interface PersistenceOptions {
  readonly repository: DocumentRepository;
  readonly versions: VersionStore;
  readonly compaction: CompactionPolicy;
  readonly versionPolicy: VersionPolicy;
  readonly documentMaxBytes: number;
  /** Injected so the cadence branches are testable without sleeping. */
  readonly now?: () => number;
  /** How long to wait before writing again what Postgres was not there for. */
  readonly healMs?: number;
  readonly log?: (message: string) => void;
}

/** The listener on one Y.Doc instance, kept so it can be removed when that instance unloads. */
type UpdateListener = (update: Uint8Array, origin: unknown) => void;

export class Persistence implements Extension {
  /**
   * Below `@hocuspocus/extension-redis`, which sets 1000 so its `onStoreDocument`
   * can take the cross-replica lock before anything writes. Ours must run inside
   * that lock, not around it: two replicas compacting one document at the same
   * instant would each truncate what the other had not folded in.
   */
  readonly priority = 100;
  readonly extensionName = 'collab-persistence';

  /**
   * Keyed by the Y.Doc INSTANCE, never by document name.
   *
   * One name can have two live instances for a moment: every client leaves,
   * Hocuspocus begins unloading the document after its store debounce, and a new
   * client connects inside that window, so a fresh Y.Doc is loaded under the same
   * name before the old one's beforeUnloadDocument has run. Keyed by name, the
   * new instance found the old entry and got no listener -- its updates were
   * applied and broadcast and never logged, which is the one failure this module
   * exists to make impossible -- and the old instance's unload then deleted
   * whatever entry the name pointed at. CI found it through the integration
   * lane's file order; `persistence.test.ts` now provokes both halves directly.
   *
   * A WeakMap, so an instance Hocuspocus drops without destroying (a crash
   * path) does not keep its listener reachable from here.
   */
  private readonly loaded = new WeakMap<Y.Doc, UpdateListener>();
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  /** Documents whose append failed: the log has a hole until one of them is written whole. */
  private readonly wounded = new WeakSet<Y.Doc>();
  /** Wounded because Postgres did not answer, so writing again can succeed. */
  private readonly away = new WeakSet<Y.Doc>();
  /** The ones a loop is writing again. */
  private readonly healing = new WeakSet<Y.Doc>();
  private readonly writing = new Set<Promise<boolean>>();

  constructor(private readonly options: PersistenceOptions) {
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((message) => console.info(`[sync] ${message}`));
  }

  /**
   * Hydrate the document: checkpoint, then every logged update above it.
   *
   * Runs BEFORE Hocuspocus attaches its own update listener, so nothing here
   * reaches `onChange` and the hydration cannot be mistaken for an edit.
   *
   * A document that does not exist is left empty rather than created. Creating
   * it here would mean any authenticated client could conjure a row by naming a
   * room -- and the handshake has already established that this caller has a
   * role on a document, so a missing row at this point is a deletion that raced
   * the connection.
   */
  async onLoadDocument(payload: onLoadDocumentPayload): Promise<void> {
    const loadedDocument = await loadDocument(
      this.options.repository,
      payload.documentName,
      payload.document,
    );
    if (loadedDocument === null) {
      this.log(`load ${payload.documentName}: no such document`);
      return;
    }
    this.log(
      `load ${payload.documentName}: checkpoint at seq ${loadedDocument.appliedSeq}, ` +
        `${loadedDocument.replayed} update(s) replayed`,
    );
  }

  /**
   * Start recording.
   *
   * `document.on('update')` is a **Yjs** API, not a Hocuspocus one, so this
   * cannot drift when Hocuspocus changes its hook payloads -- and it catches
   * writes from a `DirectConnection` too, which `onChange` does not distinguish.
   */
  async afterLoadDocument(payload: afterLoadDocumentPayload): Promise<void> {
    const documentId = payload.documentName;
    const document = payload.document;
    if (this.loaded.has(document)) return;

    const listener: UpdateListener = (update, origin) => {
      this.append(documentId, document, update, origin, payload.instance);
    };
    document.on('update', listener);
    this.loaded.set(document, listener);
    // Stop recording when the instance is DESTROYED, which Hocuspocus does as the
    // last step of an unload that really happens. See beforeUnloadDocument for
    // why that hook is the wrong moment.
    document.once('destroy', () => {
      document.off('update', listener);
      this.loaded.delete(document);
    });
  }

  /**
   * Deliberately does not stop recording.
   *
   * Hocuspocus 4.6 `unloadDocument` runs the beforeUnloadDocument hooks FIRST
   * and only then re-checks `shouldUnloadDocument`. A client that connects while
   * the hooks are awaiting -- `@hocuspocus/extension-redis` does network I/O in
   * its own -- makes it abandon the unload and keep this very Y.Doc live. When
   * the listener was detached here, that live document went on accepting and
   * broadcasting edits that were never appended: the one failure this module
   * exists to rule out. CI's integration lane hit it on a reconnect inside the
   * unload window; `persistence.test.ts` provokes it directly. The listener now
   * goes when the document is destroyed (afterLoadDocument).
   */
  async beforeUnloadDocument(payload: { documentName: string; document: Y.Doc }): Promise<void> {
    void payload;
  }

  /**
   * Append one update.
   *
   * Two origins are skipped, and both checks are on the transaction origin
   * rather than on ordering, because ordering is not something this file
   * controls:
   *
   *   - `LOAD_ORIGIN`, so a replay is never written back. **The hook ordering
   *     already covers the ordinary path** -- Hocuspocus attaches its update
   *     listener between `onLoadDocument` and `afterLoadDocument`, so the replay
   *     happens before this listener exists, and `hocuspocus-contract.test.ts`
   *     pins that. Removing this line leaves that test green, which is exactly
   *     why the line is here: it is what keeps the ordinary path from being the
   *     ONLY protection. It covers a re-hydration after load, a future version
   *     that moves the hooks, and any caller that applies the log into a
   *     document already being recorded. `persistence.test.ts` provokes that
   *     case directly.
   *   - `{ source: 'redis' }`, the origin `@hocuspocus/extension-redis` relays
   *     with. The replica that received the update from a client already
   *     appended it. Appending again would be CORRECT -- Yjs updates are
   *     idempotent, so replay still produces the right document -- and would
   *     double the log for nothing. It is an optimisation, and the comment says
   *     so because otherwise the next reader deletes it while fixing a real bug
   *     and cannot tell whether they broke something.
   */
  private append(
    documentId: string,
    document: Y.Doc,
    update: Uint8Array,
    origin: unknown,
    instance: Hocuspocus,
  ): void {
    if (origin === LOAD_ORIGIN) return;
    if (isTransactionOrigin(origin) && origin.source === 'redis') return;
    const wounded = this.wounded.has(document);
    // The loop writes the whole document, this edit with it.
    if (wounded && this.healing.has(document)) return;

    void this.write(documentId, document, wounded ? null : update, authorOf(origin)).then(
      () => void this.heal(documentId, document, instance),
    );
  }

  /**
   * One row in the log. `null` writes the whole document, which is what closes a hole:
   * the edits after a missing one cannot be replayed without it.
   *
   * False when it failed. The document in memory is ahead of the log then, and it is not
   * compacted: a checkpoint would claim an update that was never durably written, and the
   * truncation that follows would delete rows around the hole.
   */
  private async write(
    documentId: string,
    document: Y.Doc,
    update: Uint8Array | null,
    authorId: string | null,
  ): Promise<boolean> {
    // Before the document is encoded, so an edit that arrives meanwhile is logged on
    // its own.
    if (update === null) this.wounded.delete(document);
    const write = this.options.repository
      .appendUpdate(documentId, update ?? encodeState(document), authorId)
      .then(
        (seq) => {
          if (seq % 100n === 0n) this.log(`append ${documentId}: seq ${seq}`);
          return true;
        },
        (error: unknown) => {
          this.wounded.add(document);
          if (isUnavailable(error)) this.away.add(document);
          this.log(`append ${documentId} FAILED: ${(error as Error).message}`);
          return false;
        },
      );
    this.writing.add(write);
    try {
      return await write;
    } finally {
      this.writing.delete(write);
    }
  }

  /**
   * Write the document again until Postgres is back, so an edit typed while it was away
   * does not depend on somebody typing another one. An append refused for another reason
   * (the document was deleted) is not repeated.
   */
  private async heal(documentId: string, document: Y.Doc, instance: Hocuspocus): Promise<void> {
    if (!this.away.has(document) || this.healing.has(document)) return;
    this.healing.add(document);
    while (this.away.has(document) && !document.isDestroyed) {
      await new Promise((resolve) => setTimeout(resolve, this.options.healMs ?? 1000).unref());
      this.away.delete(document);
      if (this.wounded.has(document)) await this.write(documentId, document, null, null);
    }
    this.healing.delete(document);
    if (this.wounded.has(document)) return;
    this.log(`append ${documentId}: the edits made while Postgres was away are written`);
    // If everybody left meanwhile, the document waited in memory. Now it can go.
    instance.retryFailedStores();
  }

  /** Resolves when every append that was started has ended. */
  async settled(): Promise<void> {
    while (this.writing.size > 0) await Promise.all(this.writing);
  }

  /**
   * Compact if due, then cut a version if due.
   *
   * Hocuspocus debounces this hook by `STORE_DEBOUNCE_MS`, which is fine and is
   * why it is the right place for compaction: compaction is a performance
   * concern, not a durability one. The log is what survives a crash.
   */
  async onStoreDocument(payload: onStoreDocumentPayload): Promise<void> {
    const documentId = payload.documentName;
    const document = payload.document;
    if (this.wounded.has(document) && !(await this.write(documentId, document, null, null))) {
      this.log(`store ${documentId}: skipped, an append failed and the log has a hole`);
      // Thrown, so Hocuspocus keeps the document: memory is the only place the edits are.
      if (this.away.has(document)) throw new Error('Postgres is away');
      return;
    }

    await this.maybeCompact(documentId, payload.document);
    await this.maybeCutVersion(documentId, payload.document);
  }

  private async maybeCompact(documentId: string, document: Y.Doc): Promise<void> {
    const pending = await this.options.repository.pendingUpdates(documentId);
    if (!shouldCompact(pending, this.options.compaction, this.now())) return;

    // Read the rows BEFORE encoding the state, and fold in only what was read.
    // The other replica may append between these two calls; a checkpoint that
    // claimed those rows would let the truncation delete an update it does not
    // contain, which is the one unrecoverable failure in the design.
    const folded = await this.options.repository.loadUpdates(documentId, 0n);
    const plan = planCompaction(documentId, document, folded);
    if (plan === null) return;

    assertDocumentCeiling(plan.state.byteLength, 0, this.options.documentMaxBytes);
    await this.options.repository.compact(plan);
    this.log(`compact ${documentId}: folded ${folded.length} update(s) up to seq ${plan.stateSeq}`);
  }

  private async maybeCutVersion(documentId: string, document: Y.Doc): Promise<void> {
    const last = await this.options.versions.lastVersion(documentId);
    const fingerprint = documentFingerprint(document);
    if (!shouldCutVersion(last, fingerprint, this.options.versionPolicy, new Date(this.now())))
      return;

    const n = nextVersionNumber(last?.n ?? null);
    await this.options.versions.createVersion({
      documentId,
      n,
      state: encodeState(document),
      kind: kindFor(null),
      label: null,
      // An automatic version has no author. It records the document, not a
      // decision somebody made, and attributing it to whoever happened to type
      // last would be a name against a cut they did not ask for.
      authorId: null,
    });

    const existing = await this.options.versions.listForPrune(documentId);
    const doomed = planPrune(existing, this.options.versionPolicy);
    if (doomed.length > 0) await this.options.versions.deleteVersions(doomed);
    this.log(
      `version ${documentId}: cut ${n}${doomed.length > 0 ? `, pruned ${doomed.length}` : ''}`,
    );
  }
}

/**
 * The author of an update, when there is one.
 *
 * `context` is what `onAuthenticate` returned, so this is the same user the
 * handshake authorised -- never anything the client sent with the update. A
 * relayed or local origin has no author, and `author_id` is nullable for exactly
 * that reason.
 */
function authorOf(origin: unknown): string | null {
  if (!isTransactionOrigin(origin) || origin.source !== 'connection') return null;
  const context = origin.connection.context as { user?: { id?: unknown } } | undefined;
  const id = context?.user?.id;
  return typeof id === 'string' ? id : null;
}
