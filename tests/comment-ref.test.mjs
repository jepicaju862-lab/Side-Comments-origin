// Run: node --test tests/   (Node >= 22.18, which strips TypeScript types)
import { test } from "node:test";
import assert from "node:assert/strict";
import { commentRef, findComment } from "../src/commentRef.ts";
import { CommentManager } from "../src/commentManager.ts";

// Word imports: several comments, in two notes, with one timestamp (2022-11-23 00:00 JST).
const T = 1669132800000;
const card = (filePath, text, comment) => ({
    filePath, startLine: 1, startChar: 0, endLine: 1, endChar: text.length,
    selectedText: text, selectedTextHash: "h", comment, timestamp: T,
});

function sample() {
    return [
        card("notes/a.md", "甲", "a1"),
        card("notes/a.md", "乙", "a2"),
        card("notes/b.md", "丙", "b1"),
    ];
}

test("each comment object gets its own ref, and keeps it", () => {
    const list = sample();
    const refs = list.map(commentRef);
    assert.equal(new Set(refs).size, 3);
    assert.deepEqual(list.map(commentRef), refs);
});

test("findComment finds the very comment, not the first with its timestamp", () => {
    const list = sample();
    assert.equal(findComment(list, list[1]), list[1]);
    assert.equal(findComment(list, list[2]), list[2]);
    assert.equal(findComment(list, commentRef(list[2])), list[2]);
});

test("a bare timestamp prefers the given note", () => {
    const list = sample();
    assert.equal(findComment(list, T, "notes/b.md"), list[2]);
    assert.equal(findComment(list, T), list[0]);
    assert.equal(findComment(list, String(T), "notes/b.md"), list[2]);
});

test("a copy of a comment falls back to timestamp, note and text", () => {
    const list = sample();
    assert.equal(findComment(list, { ...list[2] }), list[2]);
    assert.equal(findComment(list, { ...list[1] }), list[1]);
});

test("editing one of several same-timestamp comments edits only that one", () => {
    const list = sample();
    const manager = new CommentManager(list);
    manager.editComment(list[1], "edited");
    assert.deepEqual(list.map(c => c.comment), ["a1", "edited", "b1"]);
});

test("deleting one of several same-timestamp comments deletes only that one", () => {
    const list = sample();
    const keep = [list[0], list[1]];
    const manager = new CommentManager(list);
    manager.deleteComment(list[2]);
    assert.equal(list.length, 2);
    assert.deepEqual(list, keep);
});

import { describeOrphanDeletion, recheckAndDeleteOrphans, stillOrphaned } from "../src/commentRef.ts";

test("orphan notice deletes only cards that are still orphaned", () => {
    const list = sample();
    list.forEach(c => { c.isOrphaned = true; });
    const listed = [...list];
    list[1].isOrphaned = false; // repaired or found its text again meanwhile
    assert.deepEqual(stillOrphaned(list, listed), [list[0], list[2]]);
});

test("orphan notice skips cards already gone and counts each card once", () => {
    const list = sample();
    list.forEach(c => { c.isOrphaned = true; });
    const listed = [list[0], list[0], list[2]];
    list.splice(2, 1); // deleted elsewhere meanwhile
    assert.deepEqual(stillOrphaned(list, listed), [list[0]]);
});

test("orphan notice follows a card replaced by a copy from disk", () => {
    const list = sample();
    list.forEach(c => { c.isOrphaned = true; });
    const listed = [list[1]];
    const fromDisk = { ...list[1], isOrphaned: false };
    list[1] = fromDisk;
    assert.deepEqual(stillOrphaned(list, listed), []);
});

test("recheckAndDeleteOrphans spares cards whose text is back or whose note cannot be read", async () => {
    const list = [
        { ...card("notes/a.md", "甲乙丙", "a1"), isOrphaned: true },
        { ...card("notes/a.md", "已删原文", "a2"), isOrphaned: true },
        { ...card("notes/missing.md", "不存在笔记", "m1"), isOrphaned: true },
    ];
    const manager = new CommentManager(list);
    const notesOnDisk = new Map([
        ["notes/a.md", "前文\n甲乙丙\n后文"],
    ]);

    const result = await recheckAndDeleteOrphans(
        () => list,
        manager.getOrphanedComments(),
        async (path) => {
            if (!notesOnDisk.has(path)) return false;
            await manager.updateCommentCoordinatesForFile(notesOnDisk.get(path), path);
            return true;
        },
        (oc) => manager.deleteComment(oc)
    );

    assert.deepEqual(result, { deleted: 1, kept: 1, unchecked: 1 });
    assert.deepEqual(list.map(c => c.comment), ["a1", "m1"]);
    assert.equal(list[0].comment, "a1");
    assert.equal(list[0].isOrphaned, false);
});

test("recheckAndDeleteOrphans uses the list as it is after the re-check", async () => {
    const stale = { ...card("notes/a.md", "甲乙丙", "a1"), isOrphaned: true };
    let list = [stale];
    const deleted = [];
    const result = await recheckAndDeleteOrphans(
        () => list,
        [stale],
        async () => {
            list = [{ ...stale, isOrphaned: false }];
            return true;
        },
        (oc) => deleted.push(oc)
    );
    assert.deepEqual(result, { deleted: 0, kept: 1, unchecked: 0 });
    assert.deepEqual(deleted, []);
});

test("describeOrphanDeletion names what was kept and why", () => {
    assert.equal(describeOrphanDeletion({ deleted: 2, kept: 0, unchecked: 0 }), "已删除 2 条孤立批注。");
    assert.equal(
        describeOrphanDeletion({ deleted: 0, kept: 1, unchecked: 3 }),
        "已删除 0 条孤立批注；1 条已找回原文，未删除；3 条所在笔记不存在或读取失败，未删除。"
    );
});
