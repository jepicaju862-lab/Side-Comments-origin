import type { Comment } from "./commentManager";

/**
 * A key for one comment object while the plugin runs. It is never saved.
 *
 * Comments are named by their timestamp in many places, but comments imported
 * from elsewhere (for example from Word, whose comment times go to the minute or
 * the day) can share one timestamp, also across notes. Naming them by timestamp
 * would edit, delete or show the wrong one, so the views mark each comment with
 * this key and look the comment up by it.
 */
const refs = new WeakMap<object, string>();
let nextRef = 0;

export function commentRef(comment: Comment): string {
    let ref = refs.get(comment);
    if (ref === undefined) {
        nextRef += 1;
        ref = "c" + nextRef.toString(36);
        refs.set(comment, ref);
    }
    return ref;
}

/**
 * Finds the comment that target names: the same object when it is in the list,
 * else the comment with the same ref, else (for a copy) the one with the same
 * timestamp, note and selected text, else one with the same timestamp, the one
 * in preferredFile first.
 */
export function findComment(
    comments: Comment[],
    target: Comment | number | string | null | undefined,
    preferredFile?: string | null
): Comment | undefined {
    if (target === null || target === undefined) return undefined;
    if (typeof target === "object") {
        if (comments.includes(target)) return target;
        const ref = refs.get(target);
        if (ref !== undefined) {
            const same = comments.find(c => refs.get(c) === ref);
            if (same) return same;
        }
        return comments.find(c => c.timestamp === target.timestamp
                && c.filePath === target.filePath
                && c.selectedText === target.selectedText)
            ?? findByTimestamp(comments, target.timestamp, target.filePath);
    }
    if (typeof target === "string") {
        const byRef = comments.find(c => refs.get(c) === target);
        if (byRef) return byRef;
        const ts = Number(target);
        return Number.isFinite(ts) ? findByTimestamp(comments, ts, preferredFile) : undefined;
    }
    return findByTimestamp(comments, target, preferredFile);
}

function findByTimestamp(comments: Comment[], timestamp: number, preferredFile?: string | null): Comment | undefined {
    if (preferredFile) {
        const inFile = comments.find(c => c.timestamp === timestamp && c.filePath === preferredFile);
        if (inFile) return inFile;
    }
    return comments.find(c => c.timestamp === timestamp);
}

/**
 * The comments from an orphan notice that are still orphaned now. Between the
 * notice and the click, the note may have been edited back or the comment file
 * repaired or synced in; such comments found their text again and must stay.
 */
export function stillOrphaned(comments: Comment[], listed: Comment[]): Comment[] {
    const out: Comment[] = [];
    for (const item of listed) {
        const current = findComment(comments, item);
        if (current && current.isOrphaned && !out.includes(current)) out.push(current);
    }
    return out;
}

export interface OrphanRecheckResult {
    deleted: number;
    kept: number;
}

/**
 * Re-checks the notes that hold the listed comments, then deletes only those
 * comments that are still orphaned afterwards. Used by both the orphan toast
 * notice and the settings tab button.
 */
export async function recheckAndDeleteOrphans(
    comments: Comment[],
    listed: Comment[],
    recheckFile: (filePath: string) => Promise<void>,
    deleteOne: (comment: Comment) => void
): Promise<OrphanRecheckResult> {
    if (listed.length === 0) return { deleted: 0, kept: 0 };
    const paths = [...new Set(listed.map(c => c.filePath))];
    for (const path of paths) {
        await recheckFile(path);
    }
    const toDelete = stillOrphaned(comments, listed);
    for (const oc of toDelete) {
        deleteOne(oc);
    }
    return {
        deleted: toDelete.length,
        kept: listed.length - toDelete.length,
    };
}
