import { ParseResults } from "./parsingResults";
import { Match, Position } from "./parserClasses";
import { MatchType } from "./matchTypes";
import {
    ArithmeticCertainty,
    ArithmeticReferenceState,
    evaluateArithmeticExpression
} from "./arithmeticExpressions";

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
    certainty: ArithmeticCertainty;
    /** Known literal values on all paths that can be described. */
    values: TrackedVariableValue[];
    /** Whether an analyzed control path has an untrackable value. */
    hasUnknownPath: boolean;
    /** The latest source offset that contributed to this state. */
    sourceOffset?: number;
}

interface SymbolEvent {
    offset: number;
    symbolName: string;
    expression?: Match;
    literalValue?: TrackedVariableValue;
    inControlBlock: boolean;
}

const analyses = new Map<string, SymbolEvent[]>();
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
    return getSymbolStateAt(parseResults, variableName, position);
}

/**
 * Determines the value state of either a V-variable or P-parameter at a source position.
 *
 * All preceding symbol events are evaluated in source order so expressions can reference other
 * variables and P-parameters assigned earlier in the document.
 *
 * @param parseResults The parsed source document.
 * @param symbolName The V-variable or P-parameter base name.
 * @param position The zero-based use position.
 * @returns The conservative symbol state at that position.
 */
export function getSymbolStateAt(
    parseResults: ParseResults,
    symbolName: string,
    position: Position,
    includeEventsAtPosition = true
): TrackedVariableState {
    const targetOffset = parseResultsOffsetAt(parseResults, position);
    const events = getSymbolEvents(parseResults).filter(event =>
        includeEventsAtPosition
            ? event.offset <= targetOffset
            : event.offset < targetOffset
    );
    const states = new Map<string, TrackedVariableState>();

    for (const event of events) {
        const previous = states.get(event.symbolName) ?? {
            certainty: ArithmeticCertainty.unknown,
            values: [],
            hasUnknownPath: true
        };
        const value = evaluateEventValue(event, states);
        if (event.inControlBlock) {
            const values = uniqueValues([
                ...previous.values,
                ...value.values
            ]);
            states.set(event.symbolName, {
                certainty: values.length > 0 ? ArithmeticCertainty.possible : ArithmeticCertainty.unknown,
                values,
                hasUnknownPath: previous.hasUnknownPath || value.hasUnknownPath,
                sourceOffset: event.offset
            });
        } else if (!value.hasUnknownPath && value.values.length > 0) {
            states.set(event.symbolName, {
                certainty: value.certainty,
                values: value.values,
                hasUnknownPath: false,
                sourceOffset: event.offset
            });
        } else {
            states.set(event.symbolName, {
                certainty: ArithmeticCertainty.unknown,
                values: value.values,
                hasUnknownPath: true,
                sourceOffset: event.offset
            });
        }

    }

    return states.get(symbolName) ?? {
        certainty: ArithmeticCertainty.unknown,
        values: [],
        hasUnknownPath: true
    };
}

/**
 * Resolves a symbol state for a concrete symbol match, respecting assignment sides.
 *
 * A target match sees the new value after its assignment, while a reference on the right-hand
 * side sees the state immediately before that assignment.
 *
 * @param parseResults The parsed source document.
 * @param symbolMatch The hovered symbol parser match.
 * @returns The symbol state appropriate for that exact occurrence.
 */
export function getSymbolStateAtMatch(
    parseResults: ParseResults,
    symbolMatch: Match
): TrackedVariableState {
    const assignment = findContainingMatch(
        parseResults.results.fileTree,
        symbolMatch,
        [MatchType.variableAssignment, MatchType.programParameterAssignment]
    );
    if (!assignment) {
        return getSymbolStateAt(
            parseResults,
            symbolMatch.name ?? symbolMatch.text,
            toZeroBasedPosition(symbolMatch.location.start)
        );
    }

    const valueMatch = findMatches(assignment.content, MatchType.variableAssignmentValue)[0];
    const isAssignmentTarget = symbolMatch.location.start.offset < (valueMatch?.location.start.offset ?? Infinity);
    const targetOffset = isAssignmentTarget
        ? assignment.location.end.offset
        : assignment.location.start.offset;
    return getSymbolStateAtOffset(
        parseResults,
        symbolMatch.name ?? symbolMatch.text,
        targetOffset,
        isAssignmentTarget
    );
}

/**
 * Finds a V-variable or P-parameter match at a position, including references stored inside
 * arithmetic expression AST objects.
 *
 * @param tree The parsed program tree.
 * @param position The zero-based cursor position.
 * @returns The most precise symbol match, or `null`.
 */
export function findSymbolMatchAtPosition(tree: unknown, position: Position): Match | null {
    if (Array.isArray(tree)) {
        for (const item of tree) {
            const match = findSymbolMatchAtPosition(item, position);
            if (match) {
                return match;
            }
        }
    } else if (tree && typeof tree === "object") {
        const candidate = tree as Partial<Match> & Record<string, unknown>;
        if (candidate.location
            && (candidate.type === MatchType.variable || candidate.type === MatchType.programParameter)
            && candidate.location.start.line - 1 <= position.line
            && candidate.location.end.line - 1 >= position.line
            && (candidate.location.start.line - 1 !== position.line
                || candidate.location.start.column - 1 <= position.character)
            && (candidate.location.end.line - 1 !== position.line
                || candidate.location.end.column - 1 >= position.character)) {
            return candidate as Match;
        }
        for (const value of Object.values(candidate)) {
            const match = findSymbolMatchAtPosition(value, position);
            if (match) {
                return match;
            }
        }
    }
    return null;
}

function getSymbolStateAtOffset(
    parseResults: ParseResults,
    symbolName: string,
    offset: number,
    includeEventsAtPosition: boolean
): TrackedVariableState {
    const before = parseResults.plainText.slice(0, Math.max(0, offset));
    const lines = before.split(/\r\n|\r|\n/);
    return getSymbolStateAt(
        parseResults,
        symbolName,
        new Position(lines.length - 1, lines[lines.length - 1].length),
        includeEventsAtPosition
    );
}

function findContainingMatch(
    tree: unknown,
    child: Match,
    types: MatchType[]
): Match | null {
    if (Array.isArray(tree)) {
        for (const item of tree) {
            const found = findContainingMatch(item, child, types);
            if (found) {
                return found;
            }
        }
    } else if (tree && typeof tree === "object") {
        const match = tree as Match;
        if (match.location
            && child.location.start.offset >= match.location.start.offset
            && child.location.end.offset <= match.location.end.offset
            && types.includes(match.type)) {
            return match;
        }
        if (match.content) {
            return findContainingMatch(match.content, child, types);
        }
    }
    return null;
}

function toZeroBasedPosition(position: { line: number; column: number }): Position {
    return new Position(position.line - 1, position.column - 1);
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
function getSymbolEvents(parseResults: ParseResults): SymbolEvent[] {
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
    const parameterEvents = findMatches(
        parseResults.results.fileTree,
        MatchType.programParameterAssignment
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

    const events = [...declarationEvents, ...assignmentEvents, ...parameterEvents]
        .sort((left, right) => left.offset - right.offset);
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
function parseDeclarationEvent(match: Match): SymbolEvent[] {
    if (!match.name) {
        return [];
    }
    const typeMatch = findMatches(match.content, MatchType.variableType)[0];
    const valueMatch = findMatches(match.content, MatchType.variableAssignmentValue)[0];
    const stringLength = typeMatch?.text.match(/\[(\d+)\]/)?.[1];
    return [{
        offset: match.location.start.offset,
        symbolName: match.name,
        expression: findMatches(valueMatch?.content, MatchType.arithmeticExpression)[0],
        literalValue: valueMatch && isTrackedLiteral(valueMatch.text.trim()) ? {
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
): SymbolEvent {
    const valueMatch = findMatches(match.content, MatchType.variableAssignmentValue)[0];
    return {
        offset: match.location.start.offset,
        symbolName: match.name ?? "",
        expression: findMatches(valueMatch?.content, MatchType.arithmeticExpression)[0],
        literalValue: valueMatch && isTrackedLiteral(valueMatch.text.trim())
            ? { text: valueMatch.text.trim() }
            : undefined,
        inControlBlock: isOffsetInLocations(match.location.start.offset, controlRanges)
    };
}

/**
 * Evaluates an event value against the symbol states available before that event.
 */
function evaluateEventValue(
    event: SymbolEvent,
    states: Map<string, TrackedVariableState>
): {
    values: TrackedVariableValue[];
    certainty: ArithmeticCertainty;
    hasUnknownPath: boolean;
} {
    if (!event.expression) {
        return {
            values: event.literalValue ? [event.literalValue] : [],
            certainty: ArithmeticCertainty.certain,
            hasUnknownPath: !event.literalValue
        };
    }
    const result = evaluateArithmeticExpression(
        event.expression.content,
        symbolName => toArithmeticReferenceState(states.get(symbolName))
    );
    return {
        values: result.certainty === ArithmeticCertainty.unknown
            ? []
            : result.values.map(value => {
                const text = typeof value === "string" ? value : formatExpressionNumber(value);
                return {
                    text,
                    declaredType: event.literalValue?.declaredType,
                    declaredStringLength: event.literalValue?.declaredStringLength
                };
            }),
        certainty: result.certainty,
        hasUnknownPath: result.certainty === ArithmeticCertainty.unknown || result.issues.length > 0
    };
}

function toArithmeticReferenceState(state: TrackedVariableState | undefined): ArithmeticReferenceState | null {
    if (!state || state.values.length === 0 || state.hasUnknownPath) {
        return null;
    }
    return {
        values: state.values.map(value => isQuotedString(value.text) ? value.text : Number(value.text)),
        certainty: state.certainty
    };
}

function formatExpressionNumber(value: number): string {
    return Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(15)));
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
