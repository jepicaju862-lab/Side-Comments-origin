// Run: node --test tests/   (Node >= 22.18, which strips TypeScript types)
import { test } from "node:test";
import assert from "node:assert/strict";
import { CommentFileStore, mergeComments, serializeComments } from "../src/commentStore.ts";

function fakeAdapter(initial = {}) {
    const files = new Map(Object.entries(initial));
    const log = [];
    return {
        files, log,
        async exists(p) { return files.has(p); },
        async read(p) { if (!files.has(p)) throw new Error("ENOENT " + p); return files.get(p); },
        async write(p, d) { log.push(["write", p]); files.set(p, d); },
        async remove(p) { log.push(["remove", p]); files.delete(p); },
    };
}

const P = "side-note-data/notes__a.json";
const c = (ts, extra = {}) => ({
    filePath: "notes/a.md", startLine: 1, startChar: 0, endLine: 1, endChar: 4,
    selectedText: "text", selectedTextHash: "h", comment: "comment " + ts, timestamp: ts, ...extra,
});

// Minimal stand-in for the plugin's memory: comments of one file.
function memory(initial = []) {
    const m = { comments: initial.map(x => ({ ...x })) };
    m.get = () => m.comments;
    m.set = (merged) => { m.comments = merged; };
    return m;
}

test("file synced in after startup is read in, not deleted, when its note changes", async () => {
    // Incident 2026-12-18 23:42: the comment file arrived (not in memory), then the note.
    const ad = fakeAdapter({ [P]: serializeComments([c(1), c(2)]) });
    const store = new CommentFileStore(ad); // nothing loaded at startup
    const mem = memory([]);
    const r = await store.run(() => store.sync(P, mem.get, mem.set));
    assert.equal(r, "unchanged");
    assert.deepEqual(ad.log, []);
    assert.deepEqual(mem.comments.map(x => x.timestamp), [1, 2]);
    assert.ok(ad.files.has(P));
});

test("newer file from another device is not overwritten by this device's old copy", async () => {
    const ad = fakeAdapter({ [P]: serializeComments([c(1, { comment: "new text" }), c(3)]) });
    const store = new CommentFileStore(ad);
    store.recordLoaded(P, [c(1)]); // this device loaded the old version at startup
    const mem = memory([c(1, { startLine: 5 })]); // only positions recomputed here
    await store.run(() => store.sync(P, mem.get, mem.set));
    const disk = JSON.parse(ad.files.get(P));
    assert.equal(disk.find(x => x.timestamp === 1).comment, "new text");
    assert.ok(disk.some(x => x.timestamp === 3));
    assert.equal(disk.find(x => x.timestamp === 1).startLine, 5);
});

test("a file this device never read is never deleted", async () => {
    const ad = fakeAdapter({ [P]: serializeComments([c(1)]) });
    const store = new CommentFileStore(ad);
    const mem = memory([]);
    await store.run(() => store.sync(P, mem.get, mem.set));
    assert.ok(ad.files.has(P));
    assert.equal(ad.log.filter(([op]) => op === "remove").length, 0);
});

test("deleting the last comment on this device removes the file", async () => {
    const ad = fakeAdapter({ [P]: serializeComments([c(1)]) });
    const store = new CommentFileStore(ad);
    store.recordLoaded(P, [c(1)]);
    const mem = memory([]);
    const r = await store.run(() => store.sync(P, mem.get, mem.set));
    assert.equal(r, "removed");
    assert.ok(!ad.files.has(P));
});

test("deleting a comment here does not delete a comment added elsewhere", async () => {
    const ad = fakeAdapter({ [P]: serializeComments([c(1), c(2)]) });
    const store = new CommentFileStore(ad);
    store.recordLoaded(P, [c(1)]);
    const mem = memory([]); // user deleted comment 1 here
    await store.run(() => store.sync(P, mem.get, mem.set));
    const disk = JSON.parse(ad.files.get(P));
    assert.deepEqual(disk.map(x => x.timestamp), [2]);
});

test("file deleted elsewhere: unchanged local copy is dropped, nothing written", async () => {
    const ad = fakeAdapter({});
    const store = new CommentFileStore(ad);
    store.recordLoaded(P, [c(1)]);
    const mem = memory([c(1, { isOrphaned: true })]);
    await store.run(() => store.sync(P, mem.get, mem.set));
    assert.deepEqual(mem.comments, []);
    assert.deepEqual(ad.log, []);
});

test("file deleted elsewhere but comment edited here: kept and written", async () => {
    const ad = fakeAdapter({});
    const store = new CommentFileStore(ad);
    store.recordLoaded(P, [c(1)]);
    const mem = memory([c(1, { comment: "edited here" })]);
    await store.run(() => store.sync(P, mem.get, mem.set));
    assert.equal(JSON.parse(ad.files.get(P))[0].comment, "edited here");
});

test("comments added on both devices are both kept", async () => {
    const ad = fakeAdapter({ [P]: serializeComments([c(1), c(2)]) });
    const store = new CommentFileStore(ad);
    store.recordLoaded(P, [c(1)]);
    const mem = memory([c(1), c(3)]);
    await store.run(() => store.sync(P, mem.get, mem.set));
    assert.deepEqual(JSON.parse(ad.files.get(P)).map(x => x.timestamp), [1, 2, 3]);
    assert.deepEqual(mem.comments.map(x => x.timestamp), [1, 2, 3]);
});

test("different fields changed on each side are both kept", async () => {
    const ad = fakeAdapter({ [P]: serializeComments([c(1, { color: "#ff0000" })]) });
    const store = new CommentFileStore(ad);
    store.recordLoaded(P, [c(1)]);
    const mem = memory([c(1, { comment: "edited here" })]);
    await store.run(() => store.sync(P, mem.get, mem.set));
    const one = JSON.parse(ad.files.get(P))[0];
    assert.equal(one.comment, "edited here");
    assert.equal(one.color, "#ff0000");
});

test("nothing is rewritten when content is the same", async () => {
    const ad = fakeAdapter({ [P]: serializeComments([c(1)]) });
    const store = new CommentFileStore(ad);
    store.recordLoaded(P, [c(1)]);
    const mem = memory([c(1)]);
    const r = await store.run(() => store.sync(P, mem.get, mem.set));
    assert.equal(r, "unchanged");
    assert.deepEqual(ad.log, []);
});

test("half-written file is left alone and memory kept", async () => {
    const ad = fakeAdapter({ [P]: "[{\"filePath\":" });
    const store = new CommentFileStore(ad);
    store.recordLoaded(P, [c(1)]);
    const mem = memory([c(1)]);
    const r = await store.run(() => store.sync(P, mem.get, mem.set));
    assert.equal(r, "skipped");
    assert.deepEqual(ad.log, []);
    assert.deepEqual(mem.comments.map(x => x.timestamp), [1]);
});

test("operations run one after another", async () => {
    const store = new CommentFileStore(fakeAdapter());
    const order = [];
    const slow = store.run(async () => { await new Promise(r => setTimeout(r, 20)); order.push("a"); });
    const fast = store.run(async () => { order.push("b"); });
    await Promise.all([slow, fast]);
    assert.deepEqual(order, ["a", "b"]);
});

test("mergeComments: plain three-way cases", () => {
    assert.deepEqual(mergeComments([], [], []), []);
    assert.deepEqual(mergeComments([c(1)], [c(1)], [c(1)]).map(x => x.timestamp), [1]);
    // deleted here, edited elsewhere -> edit wins
    assert.equal(mergeComments([c(1)], [], [c(1, { comment: "x" })])[0].comment, "x");
});
