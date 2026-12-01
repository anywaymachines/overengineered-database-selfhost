import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { DatabaseInteractions } from "../Classes/DatabaseInteractions";

const fresh = () => {
    const db = new Database(":memory:");
    DatabaseInteractions.initSavesTable(db);
    return db;
};
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("base64");

// the same JSON.stringify(row) updateSaveCache slices into the pages a reader concatenates
test("the hash is of the row's JSON, as the paged read serves it", () => {
    const db = fresh();
    DatabaseInteractions.insertSave(db, [{ playerID: "1", index: "2", data: { version: 39, blocks: [], note: "é\\\"" } }]);

    const served = JSON.stringify(DatabaseInteractions.getSavesOfPlayerByIDWithIndex(db, "1", "2"));
    expect(DatabaseInteractions.rowHash(db, "1", "2")).toBe(sha(served));
});

test("a missing row hashes the empty string", () => {
    expect(DatabaseInteractions.rowHash(fresh(), "1", "2")).toBe(sha(""));
});

test("any write changes the hash", () => {
    const db = fresh();
    DatabaseInteractions.insertSave(db, [{ playerID: "1", index: "2", data: { version: 39, blocks: [] } }]);
    const before = DatabaseInteractions.rowHash(db, "1", "2");

    DatabaseInteractions.insertSave(db, [{ playerID: "1", index: "2", data: { version: 39, blocks: [1] } }]);
    expect(DatabaseInteractions.rowHash(db, "1", "2")).not.toBe(before);
});

test("an unreadable row has no hash, so no condition can match it", () => {
    const db = fresh();
    db.run(`INSERT INTO saves (playerID, "index", data) VALUES ('1', '2', '{ broken')`);
    expect(DatabaseInteractions.rowHash(db, "1", "2")).toBeUndefined();
});

const save = (blocks: number[]) => ({ playerID: "1", index: "2", data: { version: 39, blocks } });
const blocksOf = (db: Database) => DatabaseInteractions.getSavesOfPlayerByIDWithIndex(db, "1", "2")?.data.blocks;

test("two writers that read the same row: the first lands, the second is refused and changes nothing", () => {
    const db = fresh();
    DatabaseInteractions.insertSave(db, [save([1])]);
    const read = DatabaseInteractions.rowHash(db, "1", "2");

    expect(DatabaseInteractions.insertSaveIfUnchanged(db, save([2]), read).result).toBe("SUCCESS");
    expect(DatabaseInteractions.insertSaveIfUnchanged(db, save([3]), read).result).toBe("CONFLICT");
    expect(blocksOf(db)).toEqual([2]);
});

test("a write returns the new row's hash, which the next write can be conditional on", () => {
    const db = fresh();
    const first = DatabaseInteractions.insertSaveIfUnchanged(db, save([1]), sha(""));
    expect(first).toEqual({ result: "SUCCESS", hash: DatabaseInteractions.rowHash(db, "1", "2") });

    if (first.result !== "SUCCESS") throw "unreachable";
    expect(DatabaseInteractions.insertSaveIfUnchanged(db, save([2]), first.hash).result).toBe("SUCCESS");
    expect(blocksOf(db)).toEqual([2]);
});

test("a write that expects no row is refused once someone else created it", () => {
    const db = fresh();
    DatabaseInteractions.insertSave(db, [save([1])]);

    expect(DatabaseInteractions.insertSaveIfUnchanged(db, save([2]), sha("")).result).toBe("CONFLICT");
    expect(blocksOf(db)).toEqual([1]);
});

test("without a condition the write is unconditional, as for a game build that sends none", () => {
    const db = fresh();
    DatabaseInteractions.insertSave(db, [save([1])]);

    expect(DatabaseInteractions.insertSaveIfUnchanged(db, save([2]), undefined)).toEqual({ result: "SUCCESS", hash: undefined });
    expect(blocksOf(db)).toEqual([2]);
});

test("an unreadable row refuses every conditional write", () => {
    const db = fresh();
    db.run(`INSERT INTO saves (playerID, "index", data) VALUES ('1', '2', '{ broken')`);

    expect(DatabaseInteractions.insertSaveIfUnchanged(db, save([2]), sha("")).result).toBe("CONFLICT");
});
