import * as path from "node:path";

/**
 * Check the value is numeric
 * Returns true or false.
 *
 * @param {*} n
 * @returns if the value is numeric
 */
export function isNumeric(n: number) {
    return !isNaN(n) && isFinite(n);
}

/**
 * Counts the number of digits of a number and return the count.
 *
 * @param {number} nr
 * @returns {number}
 */
export function digitCount(nr: number): number {
    let digitCount = 0;
    do {
        nr /= 10;
        digitCount++;
    } while (nr >= 1 || nr <= -1);
    return digitCount;
}
/**
 * Returns whether a file path is contained in a workspace directory.
 */

export function isPathInside(filePath: string, directoryPath: string): boolean {
    const relativePath = path.relative(directoryPath, filePath);
    return relativePath !== ""
        && !relativePath.startsWith(`..${path.sep}`)
        && relativePath !== ".."
        && !path.isAbsolute(relativePath);
}
