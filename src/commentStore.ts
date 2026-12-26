import type { Comment } from "./commentManager";

/**
 * Sync-safe storage for the per-note comment files in the comments data folder.
 *
 * Other programs (sync plugins such as Fast Note Sync, Obsidian Sync, iCloud, Drive)
 * can create, change or delete these files at any time, also while the plugin is
 * running. The store keeps, for every file, the content it last read from or wrote
 * to disk ("base"). Before it writes or removes a file it reads the file again and
 * merges three versions per comment (matched by commentKeys, see below):
 *
 *   base   = what this device last saw on disk
 *   local  = what is in memory now
 *   remote = what is on disk now
 *
 * so a change that arrived from another device is taken in instead of being
 * overwritten or deleted, and a file the plugin has never read is never deleted.
 */

export interface StoreAdapter {
    exists(path: string): Promise<boolean>;
    read(path: string): Promise<string>;
    write(path: string, data: string): Promise<void>;
    remove(path: string): Promise<void>;
}

export type SyncResult = "written" | "removed" | "unchanged" | "skipped";

/**
 * Fields the plugin recomputes by itself whenever a note changes. A difference in
 * these alone is not an edit by the user, so it never keeps alive a comment that
 * was deleted on another device.
 */
export const POSITION_FIELDS: ReadonlySet<string> = new Set([
    "startLine",
    "startChar",
    "endLine",
    "endChar",
    "absoluteFrom",
    "absoluteTo",
    "isOrphaned",
    "occurrenceIndex",
    "headingPath",
    "blockHash",
    "contextBefore",
    "contextAfter",
]);

type AnyRecord = Record<string, unknown>;

function stableStringify(value: unknown): string {
    if (value === undefined) return "undefined";
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
    const obj = value as AnyRecord;
    const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(obj[k])).join(",") + "}";
}

function sameValue(a: unknown, b: unknown): boolean {
    return stableStringify(a) === stableStringify(b);
}

/** True when two comment lists have identical serialized content and order. */
export function sameComments(a: Comment[], b: Comment[]): boolean {
    return sameValue(a, b);
}

function clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

/** True when a and b differ in a field the user can change (not a position field). */
export function contentDiffers(a: Comment, b: Comment): boolean {
    const ra = a as unknown as AnyRecord;
    const rb = b as unknown as AnyRecord;
    const keys = new Set([...Object.keys(ra), ...Object.keys(rb)]);
    for (const key of keys) {
        if (POSITION_FIELDS.has(key)) continue;
        if (!sameValue(ra[key], rb[key])) return true;
    }
    return false;
}

/**
 * Gives every comment in each list a key, so that the same comment gets the same
 * key in every list.
 *
 * Most comments have a timestamp of their own (Date.now() when they were made),
 * and the timestamp alone is the key. Comments imported from elsewhere, such as
 * Word comments, can share one timestamp (Word stores comment times to the minute
 * or the day). A timestamp that more than one comment carries in any of the lists
 * is not used alone: for it the key also holds the Word comment id, or else the
 * selected text, and a running number for comments that are still alike.
 */
export function commentKeys(lists: Comment[][]): string[][] {
    const shared = new Set<string>();
    for (const list of lists) {
        const seen = new Set<string>();
        for (const c of list) {
            const ts = String(c.timestamp);
            if (seen.has(ts)) shared.add(ts);
            seen.add(ts);
        }
    }
    return lists.map((list) => {
        const counts = new Map<string, number>();
        return list.map((c) => {
            const ts = String(c.timestamp);
            if (!shared.has(ts)) return ts;
            const record = c as unknown as AnyRecord;
            const wordId = record["_wordCommentId"];
            const hasWordId = (typeof wordId === "string" && wordId !== "") || typeof wordId === "number";
            const detail = hasWordId
                ? "word:" + String(wordId)
                : "text:" + (typeof c.selectedText === "string" ? c.selectedText : "");
            const base = ts + "|" + detail;
            const n = counts.get(base) ?? 0;
            counts.set(base, n + 1);
            return base + "#" + n;
        });
    });
}

function toMap(comments: Comment[], keys: string[]): Map<string, Comment> {
    const map = new Map<string, Comment>();
    comments.forEach((c, i) => map.set(keys[i], c));
    return map;
}

function mergeFields(base: Comment | undefined, local: Comment, remote: Comment): Comment {
    const rb = (base ?? {}) as unknown as AnyRecord;
    const rl = local as unknown as AnyRecord;
    const rr = remote as unknown as AnyRecord;
    const out: AnyRecord = {};
    const keys = new Set([...Object.keys(rr), ...Object.keys(rl)]);
    for (const key of keys) {
        let value: unknown;
        if (sameValue(rl[key], rr[key])) value = rr[key];
        else if (base !== undefined && sameValue(rl[key], rb[key])) value = rr[key];
        else if (base !== undefined && sameValue(rr[key], rb[key])) value = rl[key];
        // Both sides changed the same field: positions follow this device's copy of
        // the note; for content the edit made on this device wins and is synced out.
        else value = rl[key];
        if (value !== undefined) out[key] = value;
    }
    return clone(out) as unknown as Comment;
}

/**
 * Three-way merge of one comment file. Order: remote order first, then comments
 * that exist only on this device, in their local order.
 */
export function mergeComments(base: Comment[], local: Comment[], remote: Comment[]): Comment[] {
    const [bk, lk, rk] = commentKeys([base, local, remote]);
    const b = toMap(base, bk);
    const l = toMap(local, lk);
    const r = toMap(remote, rk);
    const order: string[] = [];
    const seen = new Set<string>();
    for (const k of [...rk, ...lk]) {
        if (!seen.has(k)) { seen.add(k); order.push(k); }
    }

    const result: Comment[] = [];
    for (const k of order) {
        const bc = b.get(k);
        const lc = l.get(k);
        const rc = r.get(k);
        if (lc && rc) {
            result.push(mergeFields(bc, lc, rc));
        } else if (lc && !rc) {
            // Missing on disk: new on this device, or deleted elsewhere.
            if (!bc) result.push(clone(lc));
            else if (contentDiffers(lc, bc)) result.push(clone(lc)); // edited here, keep
            // else: deleted on another device, drop
        } else if (!lc && rc) {
            // Missing in memory: new from another device, or deleted here.
            if (!bc) result.push(clone(rc));
            else if (contentDiffers(rc, bc)) result.push(clone(rc)); // edited elsewhere, keep
            // else: deleted on this device, drop
        }
    }
    return result;
}

export function serializeComments(comments: Comment[]): string {
    return JSON.stringify(comments, null, 2);
}

/** Returns undefined when the text is not a comment array (e.g. half-written). */
export function parseCommentFile(text: string): Comment[] | undefined {
    try {
        const parsed: unknown = JSON.parse(text);
        if (!Array.isArray(parsed)) return undefined;
        return parsed as Comment[];
    } catch {
        return undefined;
    }
}

export class CommentFileStore {
    private known = new Map<string, Comment[]>();
    private queue: Promise<unknown> = Promise.resolve();

    private adapter: StoreAdapter;

    constructor(adapter: StoreAdapter) {
        this.adapter = adapter;
    }

    /** Runs fn after every earlier store operation has finished. */
    run<T>(fn: () => Promise<T>): Promise<T> {
        const next = this.queue.then(fn, fn);
        this.queue = next.then(() => undefined, () => undefined);
        return next;
    }

    reset(): void {
        this.known.clear();
    }

    knownPaths(): string[] {
        return [...this.known.keys()];
    }

    /** Remembers what was read from disk for path while loading. */
    recordLoaded(path: string, comments: Comment[]): void {
        this.known.set(path, clone(comments));
    }

    /**
     * Reconciles one comment file with memory. Must be called inside run().
     * getLocal returns the in-memory comments that belong in this file; setLocal
     * receives the merged result, which is also what the file holds afterwards.
     */
    async sync(
        path: string,
        getLocal: () => Comment[],
        setLocal: (merged: Comment[]) => void
    ): Promise<SyncResult> {
        const exists = await this.adapter.exists(path);
        const diskText = exists ? await this.adapter.read(path) : null;
        let remote: Comment[] = [];
        if (diskText !== null) {
            const parsed = parseCommentFile(diskText);
            if (parsed === undefined) {
                // Unreadable (maybe still being written by a sync tool): touch nothing.
                return "skipped";
            }
            remote = parsed;
        }
        const base = this.known.get(path) ?? [];
        const local = getLocal();
        const merged = mergeComments(base, local, remote);
        setLocal(merged);

        if (merged.length === 0) {
            if (diskText !== null && base.length > 0 && remote.length > 0) {
                // Every comment the file had was deleted on this device, and nobody
                // changed the file since this device last saw it.
                await this.adapter.remove(path);
                this.known.delete(path);
                return "removed";
            }
            if (diskText !== null) this.known.set(path, []);
            else this.known.delete(path);
            return "unchanged";
        }

        const text = serializeComments(merged);
        if (text !== diskText) {
            await this.adapter.write(path, text);
            this.known.set(path, clone(merged));
            return "written";
        }
        this.known.set(path, clone(merged));
        return "unchanged";
    }
}
