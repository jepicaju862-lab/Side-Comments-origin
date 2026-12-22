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

test("a copy of a comment falls back to timestamp and note", () => {
    const list = sample();
    const copy = { ...list[2] };
    assert.equal(findComment(list, copy), list[2]);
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
