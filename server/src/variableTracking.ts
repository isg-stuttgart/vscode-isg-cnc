import { ParseResults } from "./parsingResults";
import { Match, Position } from "./parserClasses";
import { MatchType } from "./matchTypes";

/** CNC data types available for locally declared variables. */
export enum VariableDataType {
    boolean = "BOOLEAN",
    signed8 = "SGN08",
    unsigned8 = "UNS08",
    signed16 = "SGN16",
    unsigned16 = "UNS16",
    signed32 = "SGN32",
    unsigned32 = "UNS32",
    real = "REAL",
    string = "STRING"
}

/**
 * A value that can be proven from a literal declaration or assignment.
 */
export interface TrackedVariableValue {
    /** The literal source text. */
    text: string;
    /** The declared CNC type, if one was present at initialization. */
    declaredType?: VariableDataType;
    /** The declared string length for string variables. */
    declaredStringLength?: number;
}

/**
 * The conservative value state of a variable at one source position.
 */
export interface TrackedVariableState {
    /** Whether ordinary sequential execution yields one known value. */
    certainty: "certain" | "possible" | "unknown";
    /** Known literal values on all paths that can be described. */
    values: TrackedVariableValue[];
    /** Whether an analyzed control path has an untrackable value. */
    hasUnknownPath: boolean;
    /** The latest source offset that contributed to this state. */
    sourceOffset?: number;
}

interface VariableEvent {
    offset: number;
    variableName: string;
    value?: TrackedVariableValue;
    inControlBlock: boolean;
}

const analyses = new Map<string, VariableEvent[]>();
const MAX_ANALYSIS_CACHE_SIZE = 16;
const literalValuePattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * Determines the best-known value of a variable at a document position.
 *
 * Assignments outside control blocks replace the previous state. Assignments inside control
 * blocks add possible values while retaining the incoming path, because the branch condition is
 * not evaluated.
 *
 * @param parseResults The parsed source document.
 * @param variableName The base variable name, without array indices.
 * @param position The zero-based position where the variable is used.
 * @returns The conservative state at that position.
 */
export function getVariableStateAt(
    parseResults: ParseResults,
    variableName: string,
    position: Position
): TrackedVariableState {
    const targetOffset = parseResultsOffsetAt(parseResults, position);
    const events = getVariableEvents(parseResults)
        .filter(event => event.variableName === variableName && event.offset <= targetOffset)
        .sort((left, right) => left.offset - right.offset);
    let state: TrackedVariableState = { certainty: "unknown", values: [], hasUnknownPath: true };

    for (const event of events) {
        if (event.inControlBlock) {
            const values = uniqueValues([
                ...state.values,
                ...(event.value ? [event.value] : [])
            ]);
            state = {
                certainty: values.length > 0 ? "possible" : "unknown",
                values,
                hasUnknownPath: state.hasUnknownPath || event.value === undefined,
                sourceOffset: event.offset
            };
        } else if (event.value) {
            state = {
                certainty: "certain",
                values: [event.value],
                hasUnknownPath: false,
                sourceOffset: event.offset
            };
        } else {
            state = {
                certainty: "unknown",
                values: [],
                hasUnknownPath: true,
                sourceOffset: event.offset
            };
        }
    }

    return state;
}

/**
 * Returns whether a value can be used as a numeric or string cycle parameter literal.
 *
 * @param text The tracked source value.
 * @returns `true` for supported literal values.
 */
export function isTrackedLiteral(text: string): boolean {
    return literalValuePattern.test(text) || isQuotedString(text);
}

/** Returns whether a literal is surrounded by double quotes. */
export function isQuotedString(text: string): boolean {
    return text.length >= 2 && text.startsWith("\"") && text.endsWith("\"");
}

/**
 * Extracts assignment and declaration events once per document text.
 *
 * @param parseResults The parsed source document.
 * @returns Ordered parser-derived source events.
 */
function getVariableEvents(parseResults: ParseResults): VariableEvent[] {
    const cached = analyses.get(parseResults.plainText);
    if (cached) {
        return cached;
    }

    const controlRanges = findControlRanges(parseResults.plainText);
    const declarationRanges = findMatches(parseResults.results.fileTree, MatchType.varDeclaration);
    const declarationEvents = declarationRanges.flatMap(match => parseDeclarationEvent(match));
    const assignmentEvents = findMatches(
        parseResults.results.fileTree,
        MatchType.variableAssignment
    ).map(match => parseAssignmentEvent(match, controlRanges));

    /**
     * Finds conservatively treated control-flow ranges directly from control keywords.
     *
     * The source-level scan complements the existing parser, whose current control matches are
     * incomplete for several valid condition forms.
     */
    function findControlRanges(text: string): Array<{ start: { offset: number }; end: { offset: number } }> {
        const endKeywords = new Map<string, string>([
            ["IF", "ENDIF"],
            ["FOR", "ENDFOR"],
            ["WHILE", "ENDWHILE"],
            ["SWITCH", "ENDSWITCH"],
            ["DO", "ENDDO"],
            ["REPEAT", "UNTIL"]
        ]);
        const open: Array<{ expectedEnd: string; start: number }> = [];
        const ranges: Array<{ start: { offset: number }; end: { offset: number } }> = [];
        let offset = 0;
        for (const line of text.split(/\r\n|\r|\n/)) {
            const keyword = line.match(/^\s*(?:N\d+\s+)?\$(IF|ENDIF|FOR|ENDFOR|WHILE|ENDWHILE|SWITCH|ENDSWITCH|DO|ENDDO|REPEAT|UNTIL)\b/i)?.[1]?.toUpperCase();
            if (keyword && endKeywords.has(keyword)) {
                open.push({ expectedEnd: endKeywords.get(keyword)!, start: offset });
            } else if (keyword) {
                const openIndex = findLastIndex(open, item => item.expectedEnd === keyword);
                if (openIndex >= 0) {
                    const entry = open[openIndex];
                    open.splice(openIndex, 1);
                    ranges.push({
                        start: { offset: entry.start },
                        end: { offset: offset + line.length }
                    });
                }
            }
            offset += line.length;
            offset += text.slice(offset, offset + 2) === "\r\n" ? 2
                : text[offset] === "\r" || text[offset] === "\n" ? 1
                    : 0;
        }
        return ranges;
    }

    /** Finds the last matching index without depending on a newer Array helper. */
    function findLastIndex<T>(items: T[], predicate: (item: T) => boolean): number {
        for (let index = items.length - 1; index >= 0; index--) {
            if (predicate(items[index])) {
                return index;
            }
        }
        return -1;
    }

    const events = [...declarationEvents, ...assignmentEvents].sort((left, right) => left.offset - right.offset);
    analyses.set(parseResults.plainText, events);
    if (analyses.size > MAX_ANALYSIS_CACHE_SIZE) {
        const oldest = analyses.keys().next().value;
        if (oldest !== undefined) {
            analyses.delete(oldest);
        }
    }
    return events;
}

/** Parses the literal initializer and optional type from a variable declaration match. */
function parseDeclarationEvent(match: Match): VariableEvent[] {
    const variable = findMatches(match.content, MatchType.variable)[0];
    if (!variable?.name || variable.text !== variable.name) {
        return [];
    }
    const typeMatch = findMatches(match.content, MatchType.variableType)[0];
    const valueMatch = findMatches(match.content, MatchType.variableAssignmentValue)[0];
    const stringLength = typeMatch?.text.match(/\[(\d+)\]/)?.[1];
    return [{
        offset: match.location.start.offset,
        variableName: variable.name,
        value: valueMatch && isTrackedLiteral(valueMatch.text.trim()) ? {
            text: valueMatch.text.trim(),
            declaredType: parseVariableDataType(typeMatch?.text),
            declaredStringLength: stringLength ? Number(stringLength) : undefined
        } : undefined,
        inControlBlock: false
    }];
}

/**
 * Converts a parser assignment match into one variable-tracking event.
 *
 * @param match The parsed variable assignment.
 * @param controlRanges Control-flow ranges used to mark uncertain assignments.
 * @returns The tracking event represented by the assignment.
 */
function parseAssignmentEvent(
    match: Match,
    controlRanges: Array<{ start: { offset: number }; end: { offset: number } }>
): VariableEvent {
    const valueMatch = findMatches(match.content, MatchType.variableAssignmentValue)[0];
    const valueText = valueMatch?.text.trim() ?? "";
    return {
        offset: match.location.start.offset,
        variableName: match.name ?? "",
        value: isTrackedLiteral(valueText) ? { text: valueText } : undefined,
        inControlBlock: isOffsetInLocations(match.location.start.offset, controlRanges)
    };
}

/**
 * Converts a declaration type token into the constrained data type enum.
 *
 * @param value The type text captured from the declaration, optionally including array syntax.
 * @returns The matching enum value, or `undefined` if no type was declared.
 */
function parseVariableDataType(value: string | undefined): VariableDataType | undefined {
    if (!value) {
        return undefined;
    }
    const normalized = value.toUpperCase();
    if (normalized.startsWith("STRING")) {
        return VariableDataType.string;
    }
    return Object.values(VariableDataType).find(type => type === normalized);
}

/** Finds all matches of one type recursively. */
function findMatches(tree: unknown, type: MatchType): Match[] {
    const matches: Match[] = [];
    if (Array.isArray(tree)) {
        for (const child of tree) {
            matches.push(...findMatches(child, type));
        }
    } else if (tree && typeof tree === "object") {
        const candidate = tree as Match;
        if (candidate.type === type && candidate.location) {
            matches.push(candidate);
        }
        if (candidate.content) {
            matches.push(...findMatches(candidate.content, type));
        }
    }
    return matches;
}

/** Converts a zero-based position into the plain source offset used by parser locations. */
function parseResultsOffsetAt(parseResults: ParseResults, position: Position): number {
    const lines = parseResults.plainText.split(/\r\n|\r|\n/);
    let offset = 0;
    for (let line = 0; line < position.line && line < lines.length; line++) {
        offset += lines[line].length;
        const separator = parseResults.plainText.slice(offset, offset + 2) === "\r\n" ? 2
            : parseResults.plainText[offset] === "\n" || parseResults.plainText[offset] === "\r" ? 1
                : 0;
        offset += separator;
    }
    return offset + position.character;
}

/**
 * Checks whether a source offset falls within any parser location.
 *
 * @param offset The zero-based source offset to check.
 * @param locations The parser locations whose ranges are considered.
 * @returns `true` when at least one location contains the offset.
 */
function isOffsetInLocations(
    offset: number,
    locations: Array<{ start: { offset: number }; end: { offset: number } }>
): boolean {
    return locations.some(location => offset >= location.start.offset && offset < location.end.offset);
}

/**
 * Removes duplicate tracked values while preserving the last occurrence of each literal text.
 *
 * @param values The tracked values to deduplicate.
 * @returns A list containing one entry per literal source text.
 */
function uniqueValues(values: TrackedVariableValue[]): TrackedVariableValue[] {
    const byText = new Map<string, TrackedVariableValue>();
    for (const value of values) {
        byText.set(value.text, value);
    }
    return [...byText.values()];
}
