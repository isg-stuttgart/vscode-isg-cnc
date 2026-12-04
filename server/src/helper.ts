import { TextDocument } from 'vscode-languageserver-textdocument';
import { Range } from 'vscode-languageserver-types';
import { URI } from 'vscode-uri';
import { Match } from './parserClasses';


/**
 * @returns a markdown string that contains a clickable command uri to open the documentation with the given id
 */
export function getCommandUriToOpenDocu(id: string | undefined): string {
  if (!id) {
    return "";
  }
  const commandUri = URI.parse(`command:isg-cnc.openDocuWithId?${encodeURIComponent(JSON.stringify([id]))}`);
  return commandUri.toString();
}
/**
 * Converts a parser match location into an LSP range.
 *
 * @param document The document used to translate source offsets into line and character positions.
 * @param match The parser match whose location should be converted.
 * @returns The equivalent zero-based LSP range.
 */
export function rangeOfMatch(document: TextDocument, match: Match): Range {
  return Range.create(
    document.positionAt(match.location.start.offset),
    document.positionAt(match.location.end.offset)
  );
}
