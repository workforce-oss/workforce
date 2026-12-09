import test from "node:test";
import assert from "node:assert/strict";
import { MulterStreamingEngine } from "../dist/service/storage/multer_streaming_engine.js";

test("returns numeric request size when available, including zero", () => {
    const engine = new MulterStreamingEngine();
    for (const [headers, expected] of [[{}, {}], [{ "content-length": "0" }, {size: 0}], [{ "content-length": "19" }, {size: 19}]]) {
        engine._handleFile({ headers }, {}, (err, info) => { assert.ifError(err); assert.deepEqual(info, expected); });
    }
});

test("a failed upload retains the previous file and an empty Git blob hashes correctly", async t => {
    const { LocalStorageClient } = await import("../dist/service/storage/storage_client_local.js");
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { Readable } = await import("node:stream");
    const { text } = await import("node:stream/consumers");
    const root = await mkdtemp(join(tmpdir(), "wf-storage-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const storage = new LocalStorageClient(root);
    const file = ["org", "repo", "notes/release.md"];
    const empty = await storage.uploadFile(...file, Readable.from([]), 0);
    assert.equal(empty.hash, "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
    await storage.uploadFile(...file, Readable.from(["original"]));
    const broken = Readable.from((async function* () { yield "partial"; throw Error("interrupted"); })());
    await assert.rejects(storage.uploadFile(...file, broken), /interrupted/);
    const result = await storage.downloadFile(...file);
    assert.equal(await text(result.stream), "original");
    assert.equal(result.stats.size, 8);
    assert.equal(await storage.deleteFile(...file), true);
});
