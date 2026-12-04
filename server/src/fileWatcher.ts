import * as fs from "fs";
import path = require("path");

/** A closeable file watcher created by {@link createFileWatcher}. */
export interface FileWatcher {
    /** Stops watching the file and cancels pending callbacks. */
    close(): void;
}

/**
 * Watches one file and delays callbacks until a burst of filesystem events has settled.
 *
 * The directory is watched instead of the file itself so atomic file replacements are detected.
 *
 * @param filePath The absolute path of the file to watch.
 * @param onChange Called after a change event for the watched file.
 * @param onError Called when the underlying watcher emits an error.
 * @param debounceMs The delay before publishing the latest change.
 * @returns A watcher that can be closed.
 */
export function createFileWatcher(
    filePath: string,
    onChange: () => void,
    onError: (error: Error) => void,
    debounceMs = 500
): FileWatcher {
    const absolutePath = path.resolve(filePath);
    const targetName = path.basename(absolutePath);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watcher = fs.watch(path.dirname(absolutePath), (eventType, changedName) => {
        const changedNameString = changedName?.toString();
        // Some platforms do not provide a filename for watch events.
        if (changedNameString && path.normalize(changedNameString) !== path.normalize(targetName)) {
            return;
        }
        if (timer) {
            clearTimeout(timer);
        }
        timer = setTimeout(() => {
            timer = undefined;
            if (eventType === "rename" && !fs.existsSync(absolutePath)) {
                return;
            }
            onChange();
        }, debounceMs);
    });
    watcher.on("error", error => onError(error instanceof Error ? error : new Error(String(error))));

    return {
        close: () => {
            if (timer) {
                clearTimeout(timer);
                timer = undefined;
            }
            watcher.close();
        }
    };
}
