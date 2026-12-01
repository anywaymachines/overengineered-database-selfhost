import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";

export type UnparsedCommonData = {
    playerID: string,
    data: string,
}

export type UnparsedCommonDataWithIndex = UnparsedCommonData & {
    index: string,
}

export type ParsedSlotFormat = {
    playerID: string,
    data: { [key: string]: any }
}

export type ParsedSlotFormatWithIndex = ParsedSlotFormat & {
    index: string,
}

export type SavedSlotDatabaseFormat = {
    playerID: string,
    index: string,
    data: string
}


export type SavedPlayerDatabaseFormat = {
    playerID: string,
    data: string
}

export type SavedPlayerFormat = {
    playerID: string,
    data: { [key: string]: any }
}

export type InteractionResult = "SUCCESS" | "FAIL"

export namespace DatabaseInteractions {
    /* USERID \t {
         "data": { ... }, 
         "slots": [ ... ],
         "features": [ ... ],
         "settings": { ... },
         "achievements": { ... }
        }
    */
    export const initPlayerTable = (db: Database) => {
        db.run(`
            CREATE TABLE IF NOT EXISTS players (
                playerID TEXT UNIQUE,
                data TEXT
            )
        `);
    }

    export const insertPlayers = (
        db: Database,
        playerData: SavedPlayerFormat[]
    ): InteractionResult => {
        try {
            const prep = db.prepare(`
                INSERT INTO players (playerID, data) 
                VALUES ($player, $data)
                ON CONFLICT(playerID) DO UPDATE SET data = excluded.data
        `);
            db.transaction((data: typeof playerData) => {
                for (const d of data) {
                    prep.run({ $player: d.playerID, $data: JSON.stringify(d.data) });
                }
            })(playerData);
        } catch {
            return "FAIL"
        }
        return "SUCCESS"
    }

    export const getPlayerDataEntryByID = (db: Database, playerID: string) => {
        const res = db.query(`
            SELECT * FROM players 
            WHERE playerID = ? 
            LIMIT 1
        `).get(playerID) as SavedPlayerDatabaseFormat;
        if (!res) return;
        return { ...res, data: JSON.parse(res.data) }
    };

    /** Unparsed row — the only way to read one whose data will not parse. */
    export const getRawPlayerDataEntryByID = (db: Database, playerID: string) => {
        return db.query(`
            SELECT * FROM players
            WHERE playerID = ?
            LIMIT 1
        `).get(playerID) as SavedPlayerDatabaseFormat | null ?? undefined;
    };


    // SLOT DATA:
    //  INCREMENT \t INDEX \t USERID \t { "blocks": [ ... ], "version": ## }
    export const initSavesTable = (db: Database) => {
        db.run(`
            CREATE TABLE IF NOT EXISTS saves (
            increment INTEGER PRIMARY KEY AUTOINCREMENT,
            playerID TEXT,
            "index" TEXT,
            data TEXT,
            UNIQUE(playerID, "index")
            )
        `);
    }

    export const insertSave = (
        db: Database,
        saveData: ParsedSlotFormatWithIndex[]
    ): InteractionResult => {
        try {
            const prep = db.prepare(`
            INSERT INTO saves (playerID, "index", data) 
            VALUES ($player, $index, $data)
            ON CONFLICT(playerID, "index") DO UPDATE SET data = excluded.data
        `);

            db.transaction((data: typeof saveData) => {
                for (const d of data) {
                    prep.run({
                        $player: d.playerID,
                        $index: d.index,
                        $data: JSON.stringify(d.data)
                    });
                }

            })(saveData);
        } catch {
            return "FAIL"
        }
        return "SUCCESS"
    }

    // Full rows (with index), data parsed. Map to .data if you only need the blobs.
    export const getSavesOfPlayerByID = (db: Database, playerID: string) => {
        const res = db.query(`
            SELECT * FROM saves
            WHERE playerID = ?
            ORDER BY increment DESC
        `).all(playerID) as SavedSlotDatabaseFormat[];
        return res.map(v => ({ ...v, data: JSON.parse(v.data) })) as ParsedSlotFormatWithIndex[];
    };

    export const getSavesOfPlayerByIDWithIndex = (db: Database, playerID: string, index: string) => {
        const res = db.query(`
            SELECT * FROM saves 
            WHERE playerID = ? AND "index" = ?
            ORDER BY increment DESC 
            LIMIT 1
        `).get(playerID, index) as SavedSlotDatabaseFormat | undefined;
        if (!res) return;
        return { ...res, data: JSON.parse(res.data) } as ParsedSlotFormatWithIndex;
    }

    /**
     * SHA-256 of the slot as a reader of the paged endpoint (/save/:id/:index/:page) receives it: its pages concatenate
     * to exactly this JSON.stringify. The unpaged endpoint serves only `data`, which does not hash to this. A missing
     * row hashes the empty string; an unreadable one has no hash, so no write conditional on it can succeed.
     */
    export const rowHash = (db: Database, playerID: string, index: string): string | undefined => {
        let text = "";
        try {
            const row = getSavesOfPlayerByIDWithIndex(db, playerID, index);
            if (row) text = JSON.stringify(row);
        } catch {
            return;
        }
        return createHash("sha256").update(text, "utf8").digest("base64");
    };

    export type ConditionalSaveResult =
        | { result: "SUCCESS", hash: string | undefined }
        | { result: "FAIL" }
        | { result: "CONFLICT" };

    /**
     * Writes the slot only if it still hashes to `ifUnchanged`, the hash of the row as the writer read it (no
     * condition when undefined). Synchronous end to end, so nothing writes the row between the check and the
     * insert. A conditional write gets the new row's hash back, so its next one needs no read first; an
     * unconditional one does not, as hashing a large row blocks the event loop.
     */
    export const insertSaveIfUnchanged = (
        db: Database,
        save: ParsedSlotFormatWithIndex,
        ifUnchanged: string | undefined
    ): ConditionalSaveResult => {
        if (ifUnchanged !== undefined && ifUnchanged !== rowHash(db, save.playerID, save.index)) return { result: "CONFLICT" };
        if (insertSave(db, [save]) === "FAIL") return { result: "FAIL" };

        return { result: "SUCCESS", hash: ifUnchanged === undefined ? undefined : rowHash(db, save.playerID, save.index) };
    };
}