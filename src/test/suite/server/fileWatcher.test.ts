import * as assert from "assert";
import * as fs from "fs";
import path = require("path");
import { createFileWatcher } from "../../../../server/src/fileWatcher";

suite("File watcher", () => {
    test("debounces multiple changes to one file", async () => {
        const filePath = path.join(process.cwd(), "fileWatcher-test.txt");
        let changeCount = 0;
        fs.writeFileSync(filePath, "one", "utf8");
        const watcher = createFileWatcher(filePath, () => changeCount++, assert.fail, 40);

        try {
            fs.writeFileSync(filePath, "two", "utf8");
            fs.writeFileSync(filePath, "three", "utf8");
            await new Promise(resolve => setTimeout(resolve, 300));
            assert.strictEqual(changeCount, 1);
        } finally {
            watcher.close();
            fs.rmSync(filePath, { force: true });
        }
    });
});
