import {
    ArithmeticCertainty,
    ArithmeticEvaluation,
    ArithmeticIssue
} from "./arithmeticExpressions";
import { ArithmeticExpressionErrorCode } from "./arithmeticExpressionErrors";
import { Match } from "./parserClasses";

/** Structural metadata from one V-array or P-array declaration. */
export interface ArrayDefinition {
    dimensions: number[];
    sourceOffset: number;
}

/** State shape shared by scalar and individual array-element entries. */
export interface ArrayTrackableState {
    certainty: ArithmeticCertainty;
    values: Array<{ text: string }>;
    hasUnknownPath: boolean;
    sourceOffset?: number;
    issues?: ArithmeticIssue[];
}

/** Data required to resolve the target of an indexed assignment. */
export interface ArrayIndexedEvent {
    symbolName: string;
    indexExpressions?: unknown[];
}

/**
 * Returns the array elements that an assignment can update.
 *
 * A fixed index returns one element. If the index can have several values, every possible element
 * is returned. If the index is unknown at runtime, no element is returned because the complete
 * array must be treated as unknown.
 */
export function resolveArrayTargets(
    event: ArrayIndexedEvent,
    evaluateIndex: (expression: unknown) => ArithmeticEvaluation
): string[] {
    // Assignments without indices target a scalar symbol, not an array element.
    if (!event.indexExpressions?.length) {
        return [event.symbolName];
    }
    const evaluatedIndices = event.indexExpressions.map(evaluateIndex);

    // At least one dynamic index means that the exact target cannot be identified.
    if (evaluatedIndices.some(result =>
        result.certainty === ArithmeticCertainty.unknown || result.values.length === 0
    )) {
        return [];
    }

    // Build every coordinate combination, for example [0 or 1][2 or 3].
    const combinations = evaluatedIndices
        .map(result => result.values.map(Number))
        .reduce<number[][]>(
            (products, values) => products.flatMap(product =>
                values.map(value => [...product, value])
            ),
            [[]]
        );
    return [...new Set(combinations.map(indices =>
        formatArraySymbolName(event.symbolName, indices)
    ))];
}

/**
 * Returns the tracked state of a scalar value or one array element.
 *
 * The declaration stores the array sizes. Separate states are stored only for elements that are
 * actually read or assigned.
 */
export function getArrayAwareState<T extends ArrayTrackableState>(
    symbolName: string,
    states: Map<string, T>,
    definitions: Map<string, ArrayDefinition>,
    arraysWithUnknownAssignment: Set<string>,
    unknownState: (issues?: ArrayTrackableState["issues"]) => T
): T {
    const parsed = parseConcreteArraySymbol(symbolName);
    const definition = definitions.get(parsed.baseName);

    // Symbols without an array declaration use the normal scalar state.
    if (!definition) {
        return states.get(symbolName) ?? unknownState();
    }

    // The access must provide exactly one index for every declared dimension.
    if (parsed.indices.length !== definition.dimensions.length) {
        return unknownState([{
            code: ArithmeticExpressionErrorCode.arrayDimensions,
            symbolName: parsed.baseName,
            expectedDimensions: definition.dimensions.length,
            actualDimensions: parsed.indices.length
        }]);
    }

    // Indices are zero-based and must stay inside their declared dimension.
    const outOfBoundsDimension = parsed.indices.findIndex((index, dimension) =>
        !Number.isInteger(index) || index < 0 || index >= definition.dimensions[dimension]
    );
    if (outOfBoundsDimension >= 0) {
        return unknownState([{
            code: ArithmeticExpressionErrorCode.arrayIndex,
            symbolName: parsed.baseName,
            index: parsed.indices[outOfBoundsDimension],
            dimension: outOfBoundsDimension + 1,
            upperBound: definition.dimensions[outOfBoundsDimension] - 1
        }]);
    }

    // A prior assignment through a dynamic index may have changed any element.
    if (arraysWithUnknownAssignment.has(parsed.baseName)) {
        return unknownState();
    }
    return states.get(symbolName) ?? unknownState();
}

/**
 * Builds the canonical key used for one concrete scalar or array element.
 * For example, `V.L.Matrix` with indices `[1, 2]` becomes `V.L.Matrix[1][2]`.
 */
export function formatArraySymbolName(baseName: string, indices: number[] = []): string {
    return baseName + indices.map(index => `[${index}]`).join("");
}

/** Extracts declaration dimensions without confusing `STRING[n]` with an array dimension. */
export function parseArrayDimensions(match: Match): number[] | undefined {
    const declarationHead = match.text.match(/^(\S+?)(?=\s*(?::|=|$))/)?.[1] ?? "";
    const dimensions = [...declarationHead.matchAll(/\[(-?\d+)\]/g)]
        .map(item => Number(item[1]));
    return dimensions.length > 0 ? dimensions : undefined;
}

/**
 * Splits the values used to initialize an array into individual entries.
 *
 * For example, the initializer in `V.L.Values[3] = [10, 20, 30]` returns
 * `["10", "20", "30"]`. Only literal numeric and string values are tracked; unsupported or
 * runtime-dependent entries return `null` so their position remains available.
 */
export function parseArrayInitializer(
    text: string,
    isTrackedLiteral: (value: string) => boolean
): Array<string | null> {
    const trimmed = text.trim();
    if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
        return [];
    }
    return splitInitializerValues(trimmed.slice(1, -1))
        .map(value => value.replace(/\\\s*/g, " ").trim())
        .map(value => isTrackedLiteral(value) ? value : null);
}

/**
 * Maps a flat initializer position to row-major coordinates.
 *
 * A `[2, 3]` array has these flat positions:
 * `[0] [1] [2]`
 * `[3] [4] [5]`
 *
 * Flat position `4` is therefore coordinate `[1, 1]`.
 */
export function coordinatesForFlatIndex(flatIndex: number, dimensions: number[]): number[] {
    const coordinates = new Array<number>(dimensions.length);
    let remaining = flatIndex;

    // Start with the last dimension, as it changes fastest in a flat initializer.
    for (let dimension = dimensions.length - 1; dimension >= 0; dimension--) {
        coordinates[dimension] = remaining % dimensions[dimension];
        remaining = Math.floor(remaining / dimensions[dimension]);
    }
    return coordinates;
}

/**
 * Splits a concrete symbol into its base name and numeric indices.
 * For example, `V.L.Matrix[1][2]` becomes `baseName: "V.L.Matrix"` and `indices: [1, 2]`.
 * A scalar symbol such as `V.L.Value` has no indices.
 */
function parseConcreteArraySymbol(symbolName: string): { baseName: string; indices: number[] } {
    const firstIndex = symbolName.indexOf("[");
    if (firstIndex < 0) {
        return { baseName: symbolName, indices: [] };
    }
    return {
        baseName: symbolName.slice(0, firstIndex),
        indices: [...symbolName.slice(firstIndex).matchAll(/\[(-?\d+)\]/g)]
            .map(match => Number(match[1]))
    };
}

/**
 * Splits an initializer at commas outside strings.
 * For example, `10, "A,B", 30` becomes `["10", "A,B", "30"]`.
 */
function splitInitializerValues(content: string): string[] {
    const values: string[] = [];
    let current = "";
    let inString = false;
    for (const character of content) {
        if (character === "\"") {
            inString = !inString;
        }
        if (character === "," && !inString) {
            values.push(current);
            current = "";
        } else {
            current += character;
        }
    }
    values.push(current);
    return values;
}
