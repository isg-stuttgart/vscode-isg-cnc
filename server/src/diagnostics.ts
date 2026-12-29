import { Diagnostic, DiagnosticSeverity } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";
import path = require("path");
import { Cycle, Parameter, parseCyclesJson } from "../extension-resources-output/src/cycles";
import { getLocale, Locale } from "./config";
import { Match } from "./parserClasses";
import { findMatchesWithinPrgTree } from "./parserSearching";
import { getParseResults } from "./parsingResults";
import { MatchType } from "./matchTypes";
import rawCycleData from "../extension-resources-output/res/cycles.json";
import { rangeOfMatch } from "./helper";
import * as fs from "fs";
import { fileURLToPath } from "node:url";
import { createFileWatcher, FileWatcher } from "./fileWatcher";
import { getSymbolStateAt, getSymbolStateAtMatch } from "./variableTracking";
import { ArithmeticCertainty, evaluateArithmeticExpression } from "./arithmeticExpressions";
import { getArithmeticExpressionErrorMessage } from "./arithmeticExpressionErrors";
import { getDocumentationPageById } from "./config";
import { parseArrayDimensions, parseArrayInitializer } from "./arrayTracking";
import { ArithmeticExpressionErrorCode } from "./arithmeticExpressionErrors";

const source = "isg-cnc";
const arithmeticExpressionDocumentationId = "206014219";
const numericValuePattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

let activeCycles = indexCycles(parseCyclesJson(rawCycleData));
let cycleFileWatcher: FileWatcher | null = null;
let watchedCyclePath: string | null = null;

/**
 * Replaces cycle metadata used by diagnostics with a configured `cycles.json` file.
 *
 * An empty path restores the metadata bundled with the extension. Invalid metadata is rejected
 * without replacing the currently active metadata.
 *
 * @param configuredPath The `isg-cnc.cycleDiagnosticsPath` setting value.
 * @param workspaceRoots The workspace roots known to the language server.
 * @param onReload Called after successfully reloading changed metadata.
 * @param onError Called when the watched file cannot be reloaded.
 */
export function configureCycleDiagnostics(
    configuredPath: string,
    workspaceRoots: string[] | null,
    onReload: () => void = () => undefined,
    onError: (error: Error) => void = () => undefined
): void {
    if (!configuredPath.trim()) {
        activeCycles = indexCycles(parseCyclesJson(rawCycleData));
        disposeCycleDiagnosticsWatcher();
        return;
    }
    const resolvedPath = resolveCycleDiagnosticsPath(configuredPath, workspaceRoots);
    const parsedCycles = loadCyclesFromFile(resolvedPath);
    const nextWatcher = createFileWatcher(
        resolvedPath,
        () => {
            try {
                activeCycles = loadCyclesFromFile(resolvedPath);
                onReload();
            } catch (error) {
                onError(asError(error));
            }
        },
        onError
    );

    cycleFileWatcher?.close();
    cycleFileWatcher = nextWatcher;
    watchedCyclePath = resolvedPath;
    activeCycles = parsedCycles;
}

/**
 * Stops watching the custom cycle metadata file and restores watcher bookkeeping.
 */
export function disposeCycleDiagnosticsWatcher(): void {
    cycleFileWatcher?.close();
    cycleFileWatcher = null;
    watchedCyclePath = null;
}

/**
 * Returns the currently watched custom cycle metadata path.
 * Primarily useful for diagnostics and tests.
 */
export function getWatchedCycleDiagnosticsPath(): string | null {
    return watchedCyclePath;
}

/** Loads and validates cycle metadata from one JSON file. */
function loadCyclesFromFile(filePath: string): Map<string, Cycle> {
    const customCycles = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return indexCycles(parseCyclesJson(customCycles));
}

/** Normalizes unknown caught values into errors for watcher callbacks. */
function asError(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error));
}

/**
 * Validates the parameter assignments of all documented ISG cycle calls in a document.
 *
 * @param document The document whose parsed cycle calls should be validated.
 * @returns Diagnostics for unknown parameters, missing required parameters, and invalid values.
 */
export function getCycleDiagnostics(document: TextDocument): Diagnostic[] {
    // Reuse the shared parser cache because the same document is also parsed by other language features.
    const parseResults = getParseResults(document.getText());
    const cycleCalls = findMatchesWithinPrgTree(
        parseResults.results.fileTree,
        [MatchType.globalCycleCall]
    );
    const diagnostics: Diagnostic[] = [];

    for (const cycleCall of cycleCalls) {
        if (!cycleCall.name) {
            continue;
        }
        const cycle = activeCycles.get(path.parse(cycleCall.name).name);
        if (!cycle) {
            continue;
        }

        const incompleteCall = findMatchesWithinPrgTree(
            cycleCall.content,
            [MatchType.cycleCallIncomplete]
        )[0] ?? null;
        if (incompleteCall) {
            diagnostics.push({
                severity: DiagnosticSeverity.Error,
                range: rangeOfMatch(document, incompleteCall),
                source,
                code: "cycle-missing-closing-bracket",
                message: missingClosingBracketMessage()
            });
        }

        const assignments = findMatchesWithinPrgTree(
            cycleCall.content,
            [MatchType.cycleParameterAssignment]
        );
        const assignedNames = new Set(assignments.map(assignment => assignment.name));
        const missingParameters = cycle.parameterList.filter(
            parameter => parameter.requirementDictionary.required && !assignedNames.has(parameter.name)
        );

        // A missing parameter has no source token to mark, so highlight the containing call instead.
        if (missingParameters.length > 0) {
            const parameterDocumentation = getDocumentationPageById(
                cycle.documentationReference?.parameter
            );
            diagnostics.push({
                severity: DiagnosticSeverity.Error,
                range: rangeOfMatch(document, cycleCall),
                source,
                code: "cycle-missing-required-parameter",
                message: missingRequiredMessage(cycle.name, missingParameters.map(parameter => parameter.name)),
                ...(parameterDocumentation
                    ? { codeDescription: { href: parameterDocumentation } }
                    : {})
            });
        }

        // Validate each assignment within the cycle call.
        for (const assignment of assignments) {
            const parameter = cycle.parameterList.find(item => item.name === assignment.name);
            const parameterMatch = findMatchesWithinPrgTree(
                assignment.content,
                [MatchType.cycleParameter]
            )[0] ?? null;
            const parameterDocumentation = getDocumentationPageById(
                cycle.documentationReference?.parameter
            );

            // For unknown names, the parameter identifier is more useful than its assigned value.
            if (!parameter) {
                if (parameterMatch) {
                    diagnostics.push({
                        severity: DiagnosticSeverity.Error,
                        range: rangeOfMatch(document, parameterMatch),
                        source,
                        code: "cycle-unknown-parameter",
                        message: unknownParameterMessage(cycle.name, assignment.name ?? assignment.text),
                        ...(parameterDocumentation
                            ? { codeDescription: { href: parameterDocumentation } }
                            : {})
                    });
                }
                continue;
            }

            const valueMatch = findMatchesWithinPrgTree(
                assignment.content,
                [MatchType.cycleParameterValue]
            )[0] ?? null;
            if (!valueMatch || valueMatch.text.length === 0) {
                if (parameterMatch) {
                    diagnostics.push({
                        severity: DiagnosticSeverity.Error,
                        range: rangeOfMatch(document, parameterMatch),
                        source,
                        code: "cycle-missing-parameter-value",
                        message: missingValueMessage(parameter.name),
                        ...(parameterDocumentation
                            ? { codeDescription: { href: parameterDocumentation } }
                            : {})
                    });
                }
                continue;
            }

            const placeholder = findMatchesWithinPrgTree(
                valueMatch.content,
                [MatchType.cycleParameterPlaceholder]
            )[0];
            if (placeholder) {
                diagnostics.push({
                    severity: DiagnosticSeverity.Error,
                    range: rangeOfMatch(document, placeholder),
                    source,
                    code: "cycle-parameter-value",
                    message: placeholderValueMessage(parameter.name),
                    ...(parameterDocumentation
                        ? { codeDescription: { href: parameterDocumentation } }
                        : {})
                });
                continue;
            }

            const valueResult = validateParameterValue(parameter, valueMatch, getParseResults(document.getText()));
            if (valueResult) {
                // The parser supplies the exact value range, including for multiline assignments.
                diagnostics.push({
                    severity: valueResult.severity,
                    range: rangeOfMatch(document, valueMatch),
                    source,
                    code: "cycle-parameter-value",
                    message: valueResult.message,
                    ...getArithmeticOrCycleCodeDescription(
                        valueResult,
                        parameterDocumentation
                    )
                });
            }
        }
    }

    diagnostics.push(...getArithmeticDiagnostics(parseResults, cycleCalls, document));
    return diagnostics;
}

/**
 * Checks one statically evaluable parameter value against its cycle metadata.
 *
 * Dynamic parser matches, such as variables, are accepted because their runtime values are unknown.
 *
 * @param parameter The documented cycle parameter.
 * @param valueMatch The parser match representing the assigned value.
 * @param parseResults The parsed document used to resolve V-variables and P-parameters.
 * @returns A localized validation error, or `null` when the value is valid or cannot be evaluated statically.
 */
interface ParameterValueDiagnostic {
    severity: DiagnosticSeverity;
    message: string;
    arithmeticIssue?: boolean;
}

/**
 * Validates one cycle parameter assignment against its documented metadata.
 *
 * Arithmetic expressions are evaluated first by resolving their V-variable and P-parameter
 * references at the expression position. A certain invalid result becomes an error, while a
 * control-flow-dependent invalid result becomes a warning. Unknown runtime values are ignored.
 *
 * @param parameter The documented cycle parameter.
 * @param valueMatch The parser match containing the assigned value.
 * @param parseResults The parsed document used for sequential symbol resolution.
 * @returns A diagnostic with severity and localized message, or `null` for a valid/unknown value.
 */
function validateParameterValue(
    parameter: Parameter,
    valueMatch: Match,
    parseResults: ReturnType<typeof getParseResults>
): ParameterValueDiagnostic | null {
    const expression = findMatchesWithinPrgTree(
        valueMatch.content,
        [MatchType.arithmeticExpression]
    )[0];
    if (expression) {
        // Resolve each reference at the expression's source position, not at document end.
        const result = evaluateArithmeticExpression(
            expression.content,
            (symbolName, indices) => {
                const state = getSymbolStateAt(
                    parseResults,
                    symbolName + (indices?.map(index => `[${index}]`).join("") ?? ""),
                    valuePosition(expression)
                );
                if (state.arrayDimensions) {
                    return {
                        values: [],
                        certainty: ArithmeticCertainty.certain,
                        arrayDimensions: state.arrayDimensions,
                        exists: true
                    };
                }
                if (state.issues?.length) {
                    return {
                        values: [],
                        certainty: ArithmeticCertainty.certain,
                        issues: state.issues,
                        exists: false
                    };
                }
                if (state.exists !== undefined && state.values.length === 0) {
                    return {
                        values: [],
                        certainty: state.certainty,
                        exists: state.exists
                    };
                }
                return state.values.length > 0 && !state.hasUnknownPath
                    ? {
                        values: state.values.map(value =>
                            quotedStringPattern(value.text) ? value.text : Number(value.text)
                        ),
                        certainty: state.certainty,
                        exists: state.exists
                    }
                    : null;
            }
        );
        if (result.issues.length > 0) {
            // Domain errors on one possible branch are warnings; definite errors are errors.
            return {
                severity: result.certainty === ArithmeticCertainty.possible
                    ? DiagnosticSeverity.Warning
                    : DiagnosticSeverity.Error,
                message: formatArithmeticIssues(result.issues),
                arithmeticIssue: true
            };
        }
        if (result.certainty === ArithmeticCertainty.unknown || result.values.length === 0) {
            return null;
        }
        // Validate every possible numeric outcome so one invalid path can still be reported.
        const errors = result.values
            .map(value => validateLiteralValue(parameter, String(value)))
            .filter((message): message is string => message !== null);
        if (errors.length === 0) {
            return null;
        }
        return {
            severity: result.certainty === ArithmeticCertainty.possible
                ? DiagnosticSeverity.Warning
                : DiagnosticSeverity.Error,
            message: result.certainty === ArithmeticCertainty.possible
                ? uncertainValueMessage(parameter.name, errors)
                : errors[0]
        };
    }

    const error = validateLiteralValue(parameter, valueMatch.text);
    return error ? { severity: DiagnosticSeverity.Error, message: error } : null;
}

/**
 * Reports arithmetic domain errors for expressions outside cycle parameter assignments.
 *
 * Expressions inside cycle calls are intentionally skipped because `validateValue` reports their
 * issues on the cycle parameter value. Standalone assignments and other expression contexts are
 * validated here exactly once.
 *
 * @param parseResults The parsed source document.
 * @param cycleCalls All cycle call matches in the document.
 * @param document The source document used to create diagnostic ranges.
 * @returns Diagnostics for statically provable arithmetic domain errors.
 */
function getArithmeticDiagnostics(
    parseResults: ReturnType<typeof getParseResults>,
    cycleCalls: Match[],
    document: TextDocument
): Diagnostic[] {
    const diagnostics: Diagnostic[] = [];

    // Array declarations can be checked without evaluating any values.
    // ISG V-arrays currently support at most four dimensions.
    const arrayDeclarations = findMatchesWithinPrgTree(
        parseResults.results.fileTree,
        [MatchType.varDeclaration]
    );
    for (const declaration of arrayDeclarations) {
        const dimensions = parseArrayDimensions(declaration);
        if (dimensions && dimensions.length > 4) {
            diagnostics.push({
                severity: DiagnosticSeverity.Error,
                range: rangeOfMatch(document, declaration),
                source,
                code: "array-dimension-limit",
                message: getArithmeticExpressionErrorMessage(
                    ArithmeticExpressionErrorCode.arrayDimensionLimit,
                    getLocale(),
                    {
                        symbolName: declaration.name ?? declaration.text,
                        actualDimensions: dimensions.length
                    }
                ),
                ...codeDescriptionForId(arithmeticExpressionDocumentationId)
            });
        }
        // For declared arrays, compare the initializer length with the product of all dimensions.
        if (dimensions) {
            const initializerMatch = findMatchesWithinPrgTree(
                declaration.content,
                [MatchType.variableAssignmentValue]
            )[0];
            if (initializerMatch) {
                // A [2, 3] array expects 2 * 3 = 6 initializer values.
                const expectedElements = dimensions.reduce(
                    (count, dimension) => count * Math.max(0, dimension),
                    1
                );
                const actualElements = parseArrayInitializer(initializerMatch.text).length;

                // Too few or too many values would leave a mismatch between declaration and data.
                if (actualElements !== expectedElements) {
                    diagnostics.push({
                        severity: DiagnosticSeverity.Error,
                        range: rangeOfMatch(document, initializerMatch),
                        source,
                        code: "array-initializer-length",
                        message: getArithmeticExpressionErrorMessage(
                            ArithmeticExpressionErrorCode.arrayInitializerLength,
                            getLocale(),
                            {
                                symbolName: declaration.name ?? declaration.text,
                                expectedElements,
                                actualElements
                            }
                        ),
                        ...codeDescriptionForId(arithmeticExpressionDocumentationId)
                    });
                }
            }
        }
    }

    // Check indexed assignment targets separately because they are not value expressions.
    // This catches targets such as A[3] = 1 when an array of size 3 only permits indices 0..2.
    const indexedAssignments = findMatchesWithinPrgTree(
        parseResults.results.fileTree,
        [MatchType.variableAssignment, MatchType.programParameterAssignment]
    );
    for (const assignment of indexedAssignments) {
        const target = assignment.content[0] as Match;
        const indexExpressions = (
            target?.content as { arrayIndices?: unknown[] } | null
        )?.arrayIndices;
        if (!indexExpressions?.length) {
            continue;
        }

        // Tracking evaluates computed indices and reports dimension or range problems.
        const state = getSymbolStateAtMatch(parseResults, target);
        if (!state.issues?.length) {
            continue;
        }
        diagnostics.push({
            severity: DiagnosticSeverity.Error,
            range: rangeOfMatch(document, target),
            source,
            code: "arithmetic-expression-domain",
            message: formatArithmeticIssues(state.issues),
            ...codeDescriptionForId(arithmeticExpressionDocumentationId)
        });
    }
    const expressions = findMatchesWithinPrgTree(
        parseResults.results.fileTree,
        [MatchType.arithmeticExpression]
    );
    for (const expression of expressions) {
        // Cycle expressions are handled with parameter metadata and must not produce duplicate errors.
        const insideCycle = cycleCalls.some(cycle =>
            expression.location.start.offset >= cycle.location.start.offset
            && expression.location.end.offset <= cycle.location.end.offset
        );
        if (insideCycle) {
            continue;
        }
        // The reference resolver intentionally returns null for runtime-unknown symbol values.
        const result = evaluateArithmeticExpression(
            expression.content,
            (symbolName, indices) => {
                const state = getSymbolStateAt(
                    parseResults,
                    symbolName + (indices?.map(index => `[${index}]`).join("") ?? ""),
                    valuePosition(expression)
                );
                if (state.arrayDimensions) {
                    return {
                        values: [],
                        certainty: ArithmeticCertainty.certain,
                        arrayDimensions: state.arrayDimensions,
                        exists: true
                    };
                }
                if (state.issues?.length) {
                    return {
                        values: [],
                        certainty: ArithmeticCertainty.certain,
                        issues: state.issues,
                        exists: false
                    };
                }
                if (state.exists !== undefined && state.values.length === 0) {
                    return {
                        values: [],
                        certainty: state.certainty,
                        exists: state.exists
                    };
                }
                return state.values.length > 0 && !state.hasUnknownPath
                    ? {
                        values: state.values.map(value =>
                            quotedStringPattern(value.text) ? value.text : Number(value.text)
                        ),
                        certainty: state.certainty,
                        exists: state.exists
                    }
                    : null;
            }
        );
        if (result.issues.length > 0) {
            diagnostics.push({
                severity: result.certainty === ArithmeticCertainty.possible
                    ? DiagnosticSeverity.Warning
                    : DiagnosticSeverity.Error,
                range: rangeOfMatch(document, expression),
                source,
                code: "arithmetic-expression-domain",
                message: formatArithmeticIssues(result.issues),
                ...codeDescriptionForId(arithmeticExpressionDocumentationId)
            });
        }

    }
    return diagnostics;
}

/**
 * Selects an expression-documentation link for arithmetic errors and a parameter-table link
 * for ordinary cycle-value errors.
 */
function getArithmeticOrCycleCodeDescription(
    valueResult: ParameterValueDiagnostic,
    parameterDocumentation: string
): { codeDescription?: { href: string } } {
    if (valueResult.arithmeticIssue) {
        return codeDescriptionForId(arithmeticExpressionDocumentationId);
    }
    return parameterDocumentation
        ? { codeDescription: { href: parameterDocumentation } }
        : {};
}

/** Builds an optional LSP code description for one documentation id. */
function codeDescriptionForId(id: string): { codeDescription?: { href: string } } {
    const href = getDocumentationPageById(id);
    return href ? { codeDescription: { href } } : {};
}

/**
 * Localizes evaluator issue codes for the active extension locale.
 *
 * @param issues Stable issue descriptors produced by the evaluator.
 * @returns The combined localized diagnostic message.
 */
function formatArithmeticIssues(issues: Array<{
    code: Parameters<typeof getArithmeticExpressionErrorMessage>[0];
    functionName?: string;
    operator?: string;
    expectedArguments?: number;
    symbolName?: string;
    index?: number;
    expectedDimensions?: number;
    actualDimensions?: number;
    dimension?: number;
    upperBound?: number;
}>): string {
    return issues.map(issue => getArithmeticExpressionErrorMessage(
        issue.code,
        getLocale(),
        issue
    )).join(" ");
}

function valuePosition(match: Match): { line: number; character: number } {
    return {
        line: match.location.start.line - 1,
        character: match.location.start.column - 1
    };
}

/** Validates one literal value without considering control flow. */
function validateLiteralValue(parameter: Parameter, text: string): string | null {
    const isNumeric = numericValuePattern.test(text);
    const type = parameter.requirementDictionary.type.toLowerCase();

    // String parameters accept quoted strings and non-numeric expression text, but not numeric literals.
    if (type === "string") {
        return quotedStringPattern(text) || !isNumeric
            ? null
            : invalidTypeMessage(parameter.name, type);
    }

    // Unrecognized expression text is dynamic and therefore intentionally not diagnosed.
    if (!isNumeric) {
        return quotedStringPattern(text)
            ? invalidTypeMessage(parameter.name, type)
            : null;
    }

    const value = Number(text);
    const requirements = parameter.requirementDictionary;
    if ((type === "integer" || type === "int") && !Number.isInteger(value)) {
        return invalidTypeMessage(parameter.name, type);
    }
    if (requirements.notZero && value === 0) {
        return zeroNotAllowedMessage(parameter.name);
    }
    if (requirements.valueRestriction.length > 0 && !requirements.valueRestriction.includes(value)) {
        return invalidRestrictionMessage(parameter.name, requirements.valueRestriction);
    }

    // A parameter with Min2/Max2 is valid when either of its documented intervals contains the value.
    const firstRangeMatches = isInsideRange(value, requirements.min, requirements.max);
    const hasSecondRange = requirements.min2 !== undefined || requirements.max2 !== undefined;
    const secondRangeMatches = hasSecondRange && isInsideRange(value, requirements.min2, requirements.max2);
    if (!firstRangeMatches && !secondRangeMatches && requirements.valueRestriction.length === 0) {
        return invalidRangeMessage(
            parameter.name,
            [requirements.min, requirements.max],
            hasSecondRange ? [requirements.min2, requirements.max2] : undefined
        );
    }
    return null;
}

/**
 * Indexes parsed cycles for efficient lookup by the name used in cycle calls.
 *
 * @param cycles The parsed shared cycle model.
 * @returns A map keyed by cycle name.
 */
function indexCycles(cycles: Cycle[]): Map<string, Cycle> {
    return new Map(cycles.map(cycle => [cycle.name, cycle]));
}

function uncertainValueMessage(parameterName: string, errors: string[]): string {
    const details = errors[0];
    return getLocale() === Locale.de
        ? `Der Wert für @${parameterName} könnte ungültig sein, abhängig vom Kontrollfluss. ${details}`
        : `The value for @${parameterName} may be invalid depending on control flow. ${details}`;
}

/**
 * Resolves a custom cycle metadata path into an absolute filesystem path.
 *
 * @param configuredPath The path configured in VS Code.
 * @param workspaceRoots The workspace roots known to the language server.
 * @returns The resolved absolute path.
 */
function resolveCycleDiagnosticsPath(configuredPath: string, workspaceRoots: string[] | null): string {
    const workspaceRoot = workspaceRoots?.[0];
    const expandedPath = configuredPath.replace("${workspaceFolder}", workspaceRoot ?? "${workspaceFolder}");
    if (expandedPath.startsWith("file:")) {
        return fileURLToPath(expandedPath);
    }
    if (path.win32.isAbsolute(expandedPath) || path.posix.isAbsolute(expandedPath)) {
        return expandedPath;
    }
    if (!workspaceRoot) {
        throw new Error("A relative cycleDiagnosticsPath requires an open workspace folder.");
    }
    return path.resolve(workspaceRoot, expandedPath);
}

/**
 * Checks whether a source value is a quoted string literal.
 *
 * @param text The source text to inspect.
 * @returns Whether the text starts and ends with a double quote.
 */
function quotedStringPattern(text: string): boolean {
    return text.length >= 2 && text.startsWith("\"") && text.endsWith("\"");
}

/**
 * Checks whether a value belongs to an inclusive numeric interval.
 *
 * @param value The numeric value to check.
 * @param min The optional lower bound.
 * @param max The optional upper bound.
 * @returns `true` when both available bounds accept the value.
 */
function isInsideRange(value: number, min: number | undefined, max: number | undefined): boolean {
    return (min === undefined || value >= min) && (max === undefined || value <= max);
}

/**
 * Creates a localized diagnostic message for missing required parameters.
 *
 * @param cycleName The called cycle name.
 * @param parameterNames The missing parameter names without their `@` prefix.
 * @returns The localized diagnostic message.
 */
function missingRequiredMessage(cycleName: string, parameterNames: string[]): string {
    const names = parameterNames.map(name => `@${name}`).join(", ");
    return getLocale() === Locale.de
        ? `Dem Zyklusaufruf ${cycleName} fehlen erforderliche Parameter: ${names}`
        : `Cycle call ${cycleName} is missing required parameters: ${names}`;
}

/**
 * Creates a localized diagnostic message for a cycle call missing its closing bracket.
 *
 * @returns The localized diagnostic message.
 */
function missingClosingBracketMessage(): string {
    return getLocale() === Locale.de
        ? "Der Zyklusaufruf hat keine schließende eckige Klammer ]."
        : "The cycle call is missing a closing square bracket ].";
}

/**
 * Creates a localized diagnostic message for an unsupported parameter name.
 *
 * @param cycleName The called cycle name.
 * @param parameterName The unsupported parameter name.
 * @returns The localized diagnostic message.
 */
function unknownParameterMessage(cycleName: string, parameterName: string): string {
    const name = parameterName.startsWith("@") ? parameterName : `@${parameterName}`;
    return getLocale() === Locale.de
        ? `Der Parameter ${name} wird vom Zyklus ${cycleName} nicht unterstützt.`
        : `Parameter ${name} is not supported by cycle ${cycleName}.`;
}

/**
 * Creates a localized diagnostic message for an assignment without a value.
 *
 * @param parameterName The assigned parameter name.
 * @returns The localized diagnostic message.
 */
function missingValueMessage(parameterName: string): string {
    return getLocale() === Locale.de
        ? `Dem Parameter @${parameterName} fehlt ein Wert.`
        : `Parameter @${parameterName} is missing a value.`;
}

/**
 * Creates a localized diagnostic for an unfilled snippet range placeholder.
 *
 * @param parameterName The assigned parameter name.
 * @returns The localized diagnostic message.
 */
function placeholderValueMessage(parameterName: string): string {
    return getLocale() === Locale.de
        ? `Der Platzhalter für @${parameterName} muss durch einen konkreten Wert ersetzt werden.`
        : `The placeholder for @${parameterName} must be replaced with a concrete value.`;
}

/**
 * Creates a localized diagnostic message for a literal with the wrong type.
 *
 * @param parameterName The assigned parameter name.
 * @param type The expected metadata type.
 * @returns The localized diagnostic message.
 */
function invalidTypeMessage(parameterName: string, type: string): string {
    return getLocale() === Locale.de
        ? `Der Wert für @${parameterName} muss vom Typ ${type} sein.`
        : `The value for @${parameterName} must be of type ${type}.`;
}

/**
 * Creates a localized diagnostic message for a parameter that rejects zero.
 *
 * @param parameterName The assigned parameter name.
 * @returns The localized diagnostic message.
 */
function zeroNotAllowedMessage(parameterName: string): string {
    return getLocale() === Locale.de
        ? `Der Wert 0 ist für @${parameterName} nicht zulässig.`
        : `The value 0 is not allowed for @${parameterName}.`;
}

/**
 * Creates a localized diagnostic message for a value outside an explicit allowed-value list.
 *
 * @param parameterName The assigned parameter name.
 * @param values The permitted values.
 * @returns The localized diagnostic message.
 */
function invalidRestrictionMessage(parameterName: string, values: number[]): string {
    const allowed = values.join(", ");
    return getLocale() === Locale.de
        ? `Der Wert für @${parameterName} ist nicht zulässig. Erlaubt sind: ${allowed}.`
        : `The value for @${parameterName} is not allowed. Allowed values: ${allowed}.`;
}

/**
 * Creates a localized diagnostic message for a value outside all permitted ranges.
 *
 * @param parameterName The assigned parameter name.
 * @param firstRange The parameter's primary inclusive range.
 * @param secondRange The optional secondary inclusive range.
 * @returns The localized diagnostic message.
 */
function invalidRangeMessage(
    parameterName: string,
    firstRange: [number | undefined, number | undefined],
    secondRange?: [number | undefined, number | undefined]
): string {
    const ranges = [formatRange(firstRange), ...(secondRange ? [formatRange(secondRange)] : [])].join(" or ");
    return getLocale() === Locale.de
        ? `Der Wert für @${parameterName} liegt außerhalb des zulässigen Wertebereichs: ${ranges}.`
        : `The value for @${parameterName} is outside the allowed range: ${ranges}.`;
}

/**
 * Formats an inclusive numeric range for use in a diagnostic message.
 *
 * @param range The lower and upper range bounds.
 * @returns A compact representation using `Infinity` for unbounded metadata values.
 */
function formatRange(range: [number | undefined, number | undefined]): string {
    const min = range[0] === undefined || range[0] === -Infinity ? "-Infinity" : String(range[0]);
    const max = range[1] === undefined || range[1] === Infinity ? "Infinity" : String(range[1]);
    return `[${min}, ${max}]`;
}
