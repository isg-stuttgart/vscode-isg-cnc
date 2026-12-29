import { TextDocument } from "vscode-languageserver-textdocument";
import { isMatch, Match, Position } from "./parserClasses";
import { findMatchesWithinPrgTree, findPreciseMatchOfTypes } from "./parserSearching";
import { ParseResults, getParseResults } from "./parsingResults";
import { Hover, Range } from "vscode-languageserver";
import { getCycles, getISGCycleByName } from "../extension-resources-output/src/cycles";
import path = require("path");
import { getDefinition } from "./getDefinitionAndReferences";
import { getDocByUri } from "./fileSystem";
import { getLocale, Locale } from "./config";
import { getSurroundingSymbol, getSurroundingVar, replaceLinksWithCommandUris } from "./stringSearching";
import { MatchType } from "./matchTypes";
import rawJsonData from '../extension-resources-output/output_generated/genericMerged.json';
import rawCycleData from '../extension-resources-output/output_generated/genericCycles.json';
import { JsonEntry } from "../extension-resources-output/src/JsonEntry";
import { getCommandUriToOpenDocu } from "./helper";
import {
    findSymbolMatchAtPosition,
    getSymbolStateAt,
    getSymbolStateAtMatch,
    getVariableStateAt
} from "./variableTracking";
import { ArithmeticCertainty, evaluateArithmeticExpression } from "./arithmeticExpressions";
const jsonEntries: JsonEntry[] = JsonEntry.parseJsonList([...rawJsonData, ...rawCycleData] as any[]);
/**
 * Returns the hover information for the given position in the document.
 * Currently it supports cycle call and cycle parameter hover. 
 * @param position the zero-based position in the document 
 * @param textDocument the document to get the hover information for 
 * @returns the hover information item for the given position 
 */
export function getHoverInformation(position: Position, textDocument: TextDocument, rootPaths: string[] | null, openDocs: Map<string, TextDocument>): Hover | null {
    // parse to check which type of hover information is needed
    // supported types are cycle call, cycle parameter, subprogram call, GOTO, variable
    const parseResults: ParseResults = getParseResults(textDocument.getText());
    const ast = parseResults.results.fileTree;
    const surroundingPParameter = getSurroundingSymbol(textDocument.getText(), position);
    if (surroundingPParameter?.startsWith("P")) {
        const parameterMatch = findSymbolMatchAtPosition(ast, position);
        return getPParameterHover(
            surroundingPParameter,
            position,
            textDocument,
            parseResults,
            parameterMatch
        );
    }
    const surroundingVar = getSurroundingVar(textDocument.getText(), position);
    const match = findPreciseMatchOfTypes(ast, position, [
        MatchType.localPrgDefinitionName,
        MatchType.mainPrgName,
        MatchType.globalCycleCall,
        MatchType.localCycleCall,
        MatchType.globalPrgCall,
        MatchType.localPrgCall,
        MatchType.gotoBlocknumber,
        MatchType.gotoLabel,
        MatchType.label,
        MatchType.blockNumberLabel,
        MatchType.variable,
        MatchType.varDeclaration,
        MatchType.programParameter
    ]);

    // cycle call of known isg cycle -> we can provide hover information via json file
    if (!surroundingVar
        && match?.type === MatchType.globalCycleCall
        && match.name
        && getISGCycleByName(match.name)) {
        return getHoverForISGCycleCall(position, match, textDocument);
    }
    if (!match && !surroundingVar) {
        // try to get static pattern based hover information from json entries
        return getStaticPatternBasedHoverInformation(position, textDocument);
    }
    const effectiveMatch = match ?? {
        type: MatchType.variable,
        content: null,
        location: {
            start: {
                offset: textDocument.offsetAt(position),
                line: position.line + 1,
                column: position.character + 1
            },
            end: {
                offset: textDocument.offsetAt(position),
                line: position.line + 1,
                column: position.character + 1
            }
        },
        text: surroundingVar!,
        name: surroundingVar
    } as Match;
    // basic hover content containing the name and what hover type it is
    const callType = getHoverTypeString(effectiveMatch);
    const name = [MatchType.blockNumberLabel, MatchType.gotoBlocknumber].includes(effectiveMatch.type)
        ? "N" + effectiveMatch.name
        : effectiveMatch.name;
    const baseHeader = `**${name}** ${callType}\n\n`;
    let hoverContent = baseHeader;
    let commentOffset = -1;
    let defDocument = textDocument;
    let defTree = ast;

    // if it is a variable, show the variable declaration plus the variable documentation
    if (surroundingVar) {
        const symbolMatch = findPreciseMatchOfTypes(ast, position, [MatchType.variable])
            ?? findSymbolMatchAtPosition(ast, position);
        const variableState = symbolMatch
            ? getSymbolStateAtMatch(parseResults, symbolMatch)
            : getVariableStateAt(parseResults, surroundingVar, position);
        hoverContent += formatTrackedSymbolValue(variableState) + "\n\n";
        const varDefResults = getDefinitionResultsForHover(position, textDocument, rootPaths, openDocs, parseResults);
        if (!varDefResults) { return null; }
        // look 1. for a docComment before the variable declaration
        commentOffset = findFirstNonWhitespaceOffsetBefore(varDefResults.defDoc, varDefResults.defFileRange.range.start);
        const commentMatch = findPreciseMatchOfTypes(varDefResults.defParseResults.results.fileTree, varDefResults.defDoc.positionAt(commentOffset), [MatchType.blockComment]);
        if (commentMatch) {
            hoverContent += getMarkdownDocumentationOfPrgDoc(commentMatch);
        } else {
            // 2. for a line comment behind the variable declaration
            commentOffset = findFirstNonWhitespaceOffsetAfter(varDefResults.defDoc, varDefResults.defFileRange.range.end);
            const lineComment = findPreciseMatchOfTypes(varDefResults.defParseResults.results.fileTree, varDefResults.defDoc.positionAt(commentOffset), [MatchType.lineComment]);
            if (lineComment) {
                hoverContent += `${escapeMarkdownLinks(lineComment.content)}\n\n`;
            }
        }
        // comment searching done for variable
        commentOffset = -1;
    }

    // for localSubPrg, mainPrgs which are not at file beginning, label and blockNumberlabel just look before the match for a prgDoc
    if ([MatchType.mainPrgName, MatchType.localPrgDefinitionName, MatchType.label, MatchType.blockNumberLabel].includes(effectiveMatch.type)) {
        let startPos = new Position(effectiveMatch.location.start.line - 1, effectiveMatch.location.start.column - 1);
        // if hovered a mainPrgName or a localPrgDefinitionName, uste the start of the respective program/subprogram instead of the name
        if (effectiveMatch.type === MatchType.mainPrgName || effectiveMatch.type === MatchType.localPrgDefinitionName) {
            const prgMatch = findPreciseMatchOfTypes(ast, startPos, [MatchType.mainPrg, MatchType.localSubPrg]);
            if (prgMatch) {
                startPos = new Position(prgMatch.location.start.line - 1, prgMatch.location.start.column - 1);
            }
        }
        // if it is a main program and at file start, start at the beginning of the file and find the first position which is not a whitespace
        if (effectiveMatch.type === MatchType.mainPrgName && parseResults.results.mainPrgLoc?.start.line === 1) {
            commentOffset = findFirstNonWhitespaceOffsetAfter(defDocument, new Position(0, 0));
        } else {
            commentOffset = findFirstNonWhitespaceOffsetBefore(defDocument, startPos);
        }
    }
    // for any prg/cycle call, label and blockNumberLabel we have to locally search for the definition and find the offset before it
    else if ([MatchType.localPrgCall, MatchType.localCycleCall, MatchType.globalCycleCall, MatchType.globalPrgCall,
    MatchType.gotoBlocknumber, MatchType.gotoLabel].includes(effectiveMatch.type)) {
        const definitionResults = getDefinitionResultsForHover(position, textDocument, rootPaths, openDocs, parseResults);
        if (!definitionResults) { return null; }
        defDocument = definitionResults.defDoc;
        defTree = definitionResults.defParseResults.results.fileTree;
        const startPos = definitionResults.defFileRange.range.start;

        // if the definition is a main program and at file start, start at the beginning of the file and find the first position which is not a whitespace (including newline/tab characters)
        if ([MatchType.globalCycleCall, MatchType.globalPrgCall].includes(effectiveMatch.type)
            && definitionResults.defParseResults.results.mainPrgLoc?.start.line === 1) {
            commentOffset = findFirstNonWhitespaceOffsetAfter(defDocument, new Position(0, 0));
        } else {
            commentOffset = findFirstNonWhitespaceOffsetBefore(defDocument, startPos);
        }
    }


    // try to resolve a blockComment at found offset
    if (commentOffset >= 0) {
        const commentMatch = findPreciseMatchOfTypes(defTree, defDocument.positionAt(commentOffset), [MatchType.blockComment]);
        if (commentMatch) {
            hoverContent += getMarkdownDocumentationOfPrgDoc(commentMatch);
        }
    }

    // add a link to the definition if it is in another document
    if (defDocument.uri !== textDocument.uri) {
        hoverContent += `File Location: [${defDocument.uri}](${defDocument.uri})`;
    }
    // return hover element
    const headerHover: Hover = {
        contents: {
            kind: "markdown",
            value: hoverContent
        },
        range: {
            start: {
                line: effectiveMatch.location.start.line - 1,
                character: effectiveMatch.location.start.column - 1
            },
            end: {
                line: effectiveMatch.location.end.line - 1,
                character: effectiveMatch.location.end.column - 1
            }
        }
    };
    // if we found documentation (or a cross-file link), show it; otherwise fall back to the
    // static pattern based hover information and only use the bare header if that yields nothing
    if (hoverContent !== baseHeader) {
        return headerHover;
    }
    return getStaticPatternBasedHoverInformation(position, textDocument) ?? headerHover;
}

function getStaticPatternBasedHoverInformation(position: Position, textDocument: TextDocument): Hover | null {
    // try to find entry which can be found in the line and contains the hovered word
    const line = textDocument.getText(Range.create(new Position(position.line, 0), new Position(position.line + 1, 0)));
    const surroundingEntry = JsonEntry.findBestSurroundingEntry(position, line, jsonEntries);
    if (surroundingEntry) {
        const hoverText = replaceLinksWithCommandUris(
            surroundingEntry.entry.getInfoTextWithVscodeCommand(getCommandUriToOpenDocu, getLocale())
        );
        return {
            range: {
                start: {
                    line: position.line,
                    character: surroundingEntry.startIdx
                },
                end: {
                    line: position.line,
                    character: surroundingEntry.endIdx
                }
            },
            contents: {
                value: hoverText,
                kind: "markdown"
            },
        };
    } else {
        return null;
    }
}
/**
 * 
 * @param defDoc the document to search in
 * @param position the position to start the search from
 * @returns the first offset after position which is not a whitespace in the document 
 */
function findFirstNonWhitespaceOffsetAfter(defDoc: TextDocument, position: Position): number {
    let commentOffset = defDoc.offsetAt(position);
    while (commentOffset < defDoc.getText().length && /\s/.test(defDoc.getText(Range.create(defDoc.positionAt(commentOffset), defDoc.positionAt(commentOffset + 1))))) {
        commentOffset++;
    }
    return commentOffset;
}

/**
 * @param defDoc the document to search in 
 * @param position the position to start the search from 
 * @returns the first offset which is not a whitespace going backwards from the given position (not included) in the document 
 */
function findFirstNonWhitespaceOffsetBefore(defDoc: TextDocument, position: Position): number {
    // start at the start of the line, which avoids n-numbers between comment and definition to block the search
    // this can be done because #COMMENT END is always at the end of the line
    const newPos = new Position(position.line, 0);
    let offset = defDoc.offsetAt(newPos) - 1;
    const text = defDoc.getText();
    while (offset >= 0 && /\s/.test(text[offset])) {
        offset--;
    }
    return offset;
}

/**
 * Returns the hover information for the given position which is within the cycle call.
 * @param position the zero-based position in the document 
 * @param cycleMatch the cycle call match containing the position 
 * @returns the hover information item for the given position, null if no hover information is found 
 */
function getHoverForISGCycleCall(position: Position, cycleMatch: Match, textDocument: TextDocument): Hover | null {
    // find the cycle object fitting to the name of the cycle call
    if (!cycleMatch.name) { return null; }
    const cycleName = path.parse(cycleMatch.name).name;
    const cycle = getCycles().find(c => c.name === cycleName);
    if (!cycle) { return null; }
    // find the most precise match being either the cycle name or a parameter
    const cycleSubMatch = findPreciseMatchOfTypes(cycleMatch, position, [MatchType.globalCycleCallName, MatchType.cycleParameter]);
    if (!cycleSubMatch) { return null; }
    // if on cycle name, show cycle documentation via default pattern based hover information
    if (cycleSubMatch.type === MatchType.globalCycleCallName) {
        return getStaticPatternBasedHoverInformation(position, textDocument);
    }

    // else if on cycle parameter, show parameter documentation
    else if (cycleSubMatch.type === MatchType.cycleParameter) {
        const parameter = cycle.parameterList.find(p => p.name === cycleSubMatch.name);
        const assignmentHover = parameter
            ? getCycleParameterValueHover(
                cycleMatch,
                cycleSubMatch,
                getParseResults(textDocument.getText())
            )
            : "";
        return parameter ? {
            contents: parameter.getMarkupDocumentation(getLocale(), getCommandUriToOpenDocu)
                + assignmentHover,
            range: {
                start: {
                    line: cycleSubMatch.location.start.line - 1,
                    character: cycleSubMatch.location.start.column - 1
                },
                end: {
                    line: cycleSubMatch.location.end.line - 1,
                    character: cycleSubMatch.location.end.column - 1
                }
            }
        } : null;
    }

    // no hover information found
    return null;
}

/**
 * Builds additional hover markdown for the assignment belonging to a cycle parameter.
 *
 * @param cycleMatch The complete parsed cycle call.
 * @param parameterMatch The parameter-name match currently under the cursor.
 * @param parseResults The parsed document used for expression and symbol resolution.
 * @returns A localized markdown section, or an empty string when no value is available.
 */
function getCycleParameterValueHover(
    cycleMatch: Match,
    parameterMatch: Match,
    parseResults: ParseResults
): string {
    const assignment = findMatchesWithinPrgTree(
        cycleMatch.content,
        [MatchType.cycleParameterAssignment]
    ).find(candidate =>
        candidate.location.start.offset <= parameterMatch.location.start.offset
        && candidate.location.end.offset >= parameterMatch.location.end.offset
    );
    const valueMatch = assignment
        ? findMatchesWithinPrgTree(assignment.content, [MatchType.cycleParameterValue])[0]
        : undefined;
    if (!valueMatch || !valueMatch.text.trim()) {
        return "";
    }

    const sourceValue = valueMatch.text.trim();
    const expression = findMatchesWithinPrgTree(
        valueMatch.content,
        [MatchType.arithmeticExpression]
    )[0];
    if (!expression) {
        return formatAssignedValue(sourceValue, ArithmeticCertainty.certain);
    }

    const result = evaluateArithmeticExpression(
        expression.content,
        (symbolName, indices) => {
            const state = getSymbolStateAt(
                parseResults,
                symbolName + (indices?.map(index => `[${index}]`).join("") ?? ""),
                new Position(expression.location.start.line - 1, expression.location.start.column - 1)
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
                        /^".*"$/.test(value.text) ? value.text : Number(value.text)
                    ),
                    certainty: state.certainty,
                    exists: state.exists
                }
                : null;
        }
    );
    if (result.certainty === ArithmeticCertainty.unknown || result.values.length === 0) {
        return formatAssignedValue(sourceValue, ArithmeticCertainty.unknown);
    }
    const evaluatedValue = result.values.map(String).join(", ");
    return formatAssignedValue(evaluatedValue, result.certainty);
}

/**
 * Formats the assigned value section shown below cycle parameter documentation.
 */
function formatAssignedValue(value: string, certainty: ArithmeticCertainty): string {
    const isGerman = getLocale() === Locale.de;
    const label = certainty === ArithmeticCertainty.possible
        ? (isGerman ? "Mögliche zugewiesene Werte" : "Possible assigned values")
        : certainty === ArithmeticCertainty.unknown
            ? (isGerman ? "Zugewiesener Ausdruck" : "Assigned expression")
            : (isGerman ? "Zugewiesener Wert" : "Assigned value");
    return `\n\n---\n**${label}:** \`${value}\``;
}

/**
 * Formats a tracked variable or P-parameter state for hover markdown.
 *
 * @param state The tracked symbol state at the hovered position.
 * @returns Localized markdown describing the current or possible values.
 */
function formatTrackedSymbolValue(state: ReturnType<typeof getSymbolStateAt>): string {
    if (state.arrayElements && state.arrayDimensions) {
        return formatTrackedArrayValue(state);
    }
    if (state.certainty === ArithmeticCertainty.certain && state.values[0]) {
        return getLocale() === Locale.de
            ? `**Aktueller Wert:** \`${state.values[0].text}\``
            : `**Current value:** \`${state.values[0].text}\``;
    }

    if (state.certainty === ArithmeticCertainty.possible && state.values.length > 0) {
        const values = state.values.map(value => `\`${value.text}\``).join(", ");
        return getLocale() === Locale.de
            ? `**Mögliche Werte:** ${values}${state.hasUnknownPath ? " oder Laufzeitwert" : ""}`
            : `**Possible values:** ${values}${state.hasUnknownPath ? " or runtime value" : ""}`;
    }
    return getLocale() === Locale.de
        ? "**Wert:** zur Laufzeit bestimmt"
        : "**Value:** determined at runtime";
}

function formatTrackedArrayValue(state: ReturnType<typeof getSymbolStateAt>): string {
    const isGerman = getLocale() === Locale.de;
    const dimensions = state.arrayDimensions!.map(String).join(" × ");
    const title = isGerman
        ? `**Arraywerte (${dimensions}):**`
        : `**Array values (${dimensions}):**`;
    const elements = state.arrayElements!.map(element => {
        const indices = element.indices.map(index => `[${index}]`).join("");
        if (element.certainty === ArithmeticCertainty.unknown || element.values.length === 0) {
            return `- \`${indices}\`: ${isGerman ? "zur Laufzeit bestimmt" : "determined at runtime"}`;
        }
        const values = element.values.map(value => `\`${value.text}\``).join(", ");
        const suffix = element.certainty === ArithmeticCertainty.possible
            ? (isGerman ? " (möglich)" : " (possible)")
            : "";
        return `- \`${indices}\`: ${values}${suffix}`;
    });
    return [title, ...elements].join("\n");
}

/**
 * Creates hover information for a tracked P-parameter at a source position.
 *
 * @param parameterName The surrounding P-parameter name.
 * @param position The zero-based hover position.
 * @param textDocument The document containing the symbol.
 * @param parseResults The parsed document used for value tracking.
 * @returns Hover information containing the current or possible P-parameter value.
 */
function getPParameterHover(
    parameterName: string,
    position: Position,
    textDocument: TextDocument,
    parseResults: ParseResults,
    parameterMatch: Match | null
): Hover {
    const lineText = textDocument.getText().split(/\r\n|\r|\n/)[position.line] ?? "";
    const start = lineText.indexOf(parameterName);
    return {
        contents: {
            kind: "markdown",
            value: `**${parameterName}** (P-Parameter)\n\n${formatTrackedSymbolValue(
                parameterMatch
                    ? getSymbolStateAtMatch(parseResults, parameterMatch)
                    : getSymbolStateAt(parseResults, parameterName, position)
            )}`
        },
        range: {
            start: { line: position.line, character: start },
            end: { line: position.line, character: start + parameterName.length }
        }
    };
}

/**
 * Returns some important information for the definition of the match at the given position including the document, the parse results and the range of the definition.
 * @param position  the position to get the definition information for
 * @param textDocument the document where the position is in
 * @param rootPaths the root paths of the workspace  
 * @param openDocs the open documents of the workspace 
 * @param parseResults the parse results of the document 
 * @returns an object containing the definition file range, the definition document and the parse results of the definition document 
 */
function getDefinitionResultsForHover(position: Position, textDocument: TextDocument, rootPaths: string[] | null, openDocs: Map<string, TextDocument>, parseResults: ParseResults) {
    const definitionResults = getDefinition(parseResults, position, textDocument.uri, rootPaths, openDocs);
    const definitions = definitionResults.definitionRanges;
    // if no definition found, return null
    if (definitions.length === 0) {
        return null;
    }

    // if multiple definitions found use the first one
    const def = definitions[0];
    const defDoc = getDocByUri(def.uri, openDocs);

    // if the definition is in the same document, use the parse results of the document
    let defParseResults;
    if (def.uri === textDocument.uri) {
        defParseResults = parseResults;
    }
    // else the definition is in another document which has been already parsed while searching for the definition, use the file tree of the parsed document
    else {
        defParseResults = definitionResults.uriToParsedDocs.get(def.uri)!;
    }
    if (!defParseResults) {
        throw new Error("No parse results found for definition of " + def.uri + " while getting hover information.");
    }

    return {
        defFileRange: def,
        defDoc,
        defParseResults
    };
}

/**
 * @param match the match to get the call type string for
 * @returns the hover type string in the current locale or empty string if match is not a valid type
 */
function getHoverTypeString(subProgramCall: Match) {
    let hoverType = "";
    const isEnglish = getLocale() === Locale.en;
    switch (subProgramCall.type) {
        case MatchType.localPrgDefinitionName:
            hoverType = isEnglish ? "Local Subprogram" : "Lokales Unterprogramm";
            break;
        case MatchType.mainPrgName:
            hoverType = isEnglish ? "Main Program" : "Hauptprogramm";
            break;
        case MatchType.globalCycleCall:
            hoverType = isEnglish ? "Global Cycle Call" : "Globaler Zyklusaufruf";
            break;
        case MatchType.localCycleCall:
            hoverType = isEnglish ? "Local Cycle Call" : "Lokaler Zyklusaufruf";
            break;
        case MatchType.globalPrgCall:
            hoverType = isEnglish ? "Global Subprogram Call" : "Globaler Unterprogrammaufruf";
            break;
        case MatchType.localPrgCall:
            hoverType = isEnglish ? "Local Subprogram Call" : "Lokaler Unterprogrammaufruf";
            break;
        case MatchType.gotoLabel:
            hoverType = "GOTO Label";
            break;
        case MatchType.gotoBlocknumber:
            hoverType = isEnglish ? "GOTO Blocknumber" : "GOTO Blocknummer";
            break;
        case MatchType.label:
            hoverType = "Label";
            break;
        case MatchType.blockNumberLabel:
            hoverType = isEnglish ? "Blocknumber Label" : "Blocknummer Label";
            break;
        case MatchType.varDeclaration:
            hoverType = isEnglish ? "Variable Declaration" : "Variablendeklaration";
            break;
        case MatchType.variable:
            hoverType = isEnglish ? "Variable" : "Variable";
            break;
        default:
            return "";
    }
    return "(" + hoverType + ")";
}

/**
 * @param commentMatch the prgDoc match to get the documentation for 
 * @returns the markdown documentation of the prgDoc match 
 */
function getMarkdownDocumentationOfPrgDoc(commentMatch: Match): string {
    let markdown = "";
    for (const contentItem of commentMatch.content) {
        if (isMatch(contentItem)) {// contentItem is a special comment like a @param or @return
            const matchTypeString = contentItem.type.slice(0, -3); // remove "Doc" suffix
            const nameString = contentItem.name ? ` \`\`\`${escapeMarkdownLinks(contentItem.name)}\`\`\` ` : "";
            const infoText = contentItem.content ? ` — ${escapeMarkdownLinks(contentItem.content)}` : "";
            markdown += `*@${matchTypeString}*${nameString}${infoText}`;
        }
        else if (typeof contentItem === "string") { // contentItem is a simple comment
            markdown += `${escapeMarkdownLinks(contentItem)}`;
        }
        else { // otherwise skip
            continue;
        }
        markdown += "\n\n";
    }
    return markdown;
}

/**
 * Escapes characters in file-derived comment text that could otherwise form a clickable
 * markdown/command link. This is defense-in-depth on top of the markdown "enabledCommands"
 * restriction configured on the client.
 */
function escapeMarkdownLinks(text: string): string {
    return text.replace(/[[\]<>]/g, (c) => "\\" + c);
}

