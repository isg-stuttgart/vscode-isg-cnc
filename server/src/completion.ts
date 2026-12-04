import { CompletionItem, CompletionItemKind, InsertTextFormat, InsertTextMode, Range } from 'vscode-languageserver';
import { CycleSnippetFormatting, getCycleSnippetFormatting, getExtensionForCycles, getLocale } from './config';
import { TextDocument } from 'vscode-languageserver-textdocument';
import * as ls from 'vscode-languageserver';
import { Match, Position } from './parserClasses';
import { Cycle, getCycles } from '../extension-resources-output/src/cycles';
import { findMatchesWithinPrgTree, findPreciseMatchOfTypes } from './parserSearching';
import { getParseResults } from './parsingResults';
import path = require('path');
import { MatchType } from './matchTypes';
import { ItemKind, JsonEntry } from '../extension-resources-output/src/JsonEntry';
import rawJsonData from '../extension-resources-output/output_generated/genericMerged.json';
import { replaceLinksWithCommandUris } from './stringSearching';
import { getCommandUriToOpenDocu } from './helper';
/**
 * A list of all cycle completions, independent of the position in the document.
 * 
 * This list is updated once on startup and then only when an important setting, namely cycleSnippetFormatting, locale, documentationPath or extensionForCycles is changed.
 */
let staticCycleCompletions: CompletionItem[];
let staticGeneralCompletions: CompletionItem[] = [];
updateStaticGeneralCompletions();

export function updateStaticGeneralCompletions(): void {
    const jsonEntries: JsonEntry[] = JsonEntry.parseJsonList(rawJsonData as any[]);
    const completions: CompletionItem[] = [];
    const locale = getLocale();
    for (const entry of jsonEntries) {
        const kind = entry.kind === ItemKind.FUNCTION ? CompletionItemKind.Function : CompletionItemKind.Snippet;
        const docString = replaceLinksWithCommandUris(entry.getInfoTextWithVscodeCommand(getCommandUriToOpenDocu, locale));

        const completionItem: CompletionItem = {
            label: entry.label,
            kind: kind,
            insertText: entry.completionText,
            filterText: entry.filterText ?? entry.label,
            documentation: {
                kind: 'markdown',
                value: docString
            },
            detail: entry.shortDescription[locale],
            insertTextFormat: InsertTextFormat.Snippet,
            insertTextMode: InsertTextMode.adjustIndentation
        };
        completions.push(completionItem);
    }
    staticGeneralCompletions = completions;
}

/**
 * Returns the completions for the given position in the document.
 * Currently it supports cycle completions and cycle parameter completions.
 * @param pos the zero-based position in the document
 * @param doc the document to get the completions for
 * @returns the completions for the given position 
 */
export function getCompletions(pos: Position, doc: TextDocument): CompletionItem[] {
    let cycleCompletions: CompletionItem[] = [];
    try {
        cycleCompletions = getCycleCompletions(pos, doc);
    } catch (error) {
        // a parse failure (e.g. the grammar timeout on very large files) must not suppress the
        // static general completions as well
        console.error("Failed to compute cycle completions: " + error);
    }
    return [...staticGeneralCompletions, ...cycleCompletions];
}

export function getCycleCompletions(pos: Position, doc: TextDocument): CompletionItem[] {
    const parseResults = getParseResults(doc.getText());
    // if the position is within a cycle call, get the completions for the cycle
    const cycle = findPreciseMatchOfTypes(parseResults.results.fileTree, pos, [MatchType.globalCycleCall]);
    const cycleCompletions = [];
    if (cycle) {
        const isIncompleteName = cycle.name
            && findMatchesWithinPrgTree(cycle.content, [MatchType.cycleCallIncomplete]).length > 0
            && !getCycles().some(knownCycle => knownCycle.name === path.parse(cycle.name!).name);
        // An incomplete call can contain a cycle name that the user is still typing.
        if (isIncompleteName) {
            cycleCompletions.push(...getReplaceCompletion(pos, doc, staticCycleCompletions, "L "));
        } else {
            cycleCompletions.push(...getCompletionsWithinCycle(pos, doc, cycle));
        }
    } else {
        cycleCompletions.push(...getReplaceCompletion(pos, doc, staticCycleCompletions, "L "));
    }
    return cycleCompletions;
}

/**
 * Converts the given completions to replace completions, replacing longest matching prefix before the insertion position.
 * @param pos the position in the document 
 * @param doc the document to get the completions for 
 * @param completionsToEdit the completions to convert to replace completions 
 * @param startFilter filters possible prefixes of the completions, e.g. "L " for cycles to only observe prefixes starting with "L " 
 * @returns the replace-completions for the given position 
 */
function getReplaceCompletion(pos: Position, doc: TextDocument, completionsToEdit: CompletionItem[], startFilter?: string): CompletionItem[] {
    // shallow-copy each item so we can attach a textEdit without mutating the shared (static) items;
    // a full JSON deep-copy of the whole list (incl. large markdown docs) on every request is wasteful
    const completions: CompletionItem[] = completionsToEdit.map(completion => ({ ...completion }));
    let startCharacter = pos.character - 1;
    while (startCharacter >= 0) {
        const text = doc.getText(Range.create(pos.line, startCharacter, pos.line, pos.character));

        if (!startFilter || text.toLowerCase().startsWith(startFilter.toLowerCase())) { // saves a lot of checks
            for (const completion of completions) {
                // if the completion starts with the text, adapt it to replace the text
                if (completion.insertText && completion.insertText.toLowerCase().startsWith(text.toLowerCase())) {
                    completion.textEdit = ls.TextEdit.replace({
                        start: { line: pos.line, character: startCharacter },
                        end: { line: pos.line, character: pos.character }
                    }, completion.insertText);
                }
            }
        }
        startCharacter--;
    }
    return completions;
}

/**
 * Creates a completion item for a cycle based on the given parameters.
 * @param cycle the cycle to create the completion for
 * @param onlyRequired whether to include only required parameters
 * @param snippetFormat the formatting of the snippet (multi-line or single-line parameters) 
 * @returns the completion item for the cycle
 */
function getStaticCycleCompletion(cycle: Cycle, onlyRequired: boolean, snippetFormat: CycleSnippetFormatting): CompletionItem {
    const fileExtension = getExtensionForCycles();
    const requiredString = onlyRequired ? "required" : "all";
    const detail = cycle.descriptionDictionary.getDescription(getLocale());
    const completionItem: CompletionItem = {
        label: "Cycle: " + cycle.name + " (" + requiredString + " params)",
        kind: CompletionItemKind.Function,
        detail: detail,
        documentation: {
            kind: 'markdown',
            value: replaceLinksWithCommandUris(cycle.getMarkupDocumentation(getLocale()))
        },
        insertTextFormat: InsertTextFormat.Snippet,
        insertTextMode: InsertTextMode.adjustIndentation,
        insertText: cycle.getCompletion(onlyRequired, snippetFormat, fileExtension)
    };
    return completionItem;
}

/**
 * Get the completions for the given position which must be within the cycleMatch.
 * If the position is in the parameter list of a cycle call, it returns the completions for the missing parameters, otherwise it returns an empty list. 
 * @param pos the position in the document 
 * @param doc the document to get the completions for 
 * @param cycleMatch the cycle call match where the current position is in  
 * @returns the completions for the given position within the cycle call 
 */
function getCompletionsWithinCycle(pos: Position, doc: TextDocument, cycleMatch: Match): CompletionItem[] {
    // trim file ending from cycle name
    if (!cycleMatch.name) {
        return [];
    }
    const cycleName = path.parse(cycleMatch.name).name;
    const cycle = getCycles().find(c => c.name === cycleName);
    const currentParamList = findPreciseMatchOfTypes(cycleMatch.content, pos, [MatchType.cycleParamList]);
    if (!cycle || currentParamList === null) {
        return [];
    }
    const currentParamMatches = findMatchesWithinPrgTree(currentParamList?.content, [MatchType.cycleParameter], undefined);
    const missingParams = cycle.parameterList.filter(p => !currentParamMatches.find(m => m.name === p.name));
    const completions: CompletionItem[] = [];
    for (const param of missingParams) {
        const insertText = "@" + param.name + "=" + param.getPlaceholder(1);
        completions.push({
            label: param.name,
            kind: CompletionItemKind.Field,
            documentation: param.getMarkupDocumentation(getLocale(), getCommandUriToOpenDocu),
            insertText: insertText,
            insertTextFormat: InsertTextFormat.Snippet,
            filterText: insertText
        });
    }
    return getReplaceCompletion(pos, doc, completions, "@");
}

/**
 * Updates the static cycle completions based on the current settings.
 */
export function updateStaticCycleCompletions(): void {
    const cycles: Cycle[] = getCycles();
    const completions: CompletionItem[] = [];
    const snippetFormat: CycleSnippetFormatting = getCycleSnippetFormatting();
    for (const cycle of cycles) {
        completions.push(getStaticCycleCompletion(cycle, true, snippetFormat));
        completions.push(getStaticCycleCompletion(cycle, false, snippetFormat));
    }
    staticCycleCompletions = completions;
}
// update once on startup
updateStaticCycleCompletions();
