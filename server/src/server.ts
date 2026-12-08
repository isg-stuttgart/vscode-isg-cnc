import {
	createConnection,
	TextDocuments,
	ProposedFeatures,
	InitializeParams,
	DidChangeConfigurationNotification,
	FileChangeType,
	TextDocumentSyncKind,
	InitializeResult,
	Position as LspPosition,
	Range
} from 'vscode-languageserver/node';
import { fileURLToPath } from 'node:url';
import {
	TextDocument
} from 'vscode-languageserver-textdocument';
import * as parser from './getDefinitionAndReferences';
import { Position } from './parserClasses';
import * as config from './config';
import { getCompletions, updateStaticCycleCompletions, updateStaticGeneralCompletions } from './completion';
import { getHoverInformation } from './hover';
import { getParseResults } from './parsingResults';
import { provideDocumentFormattingEdits } from './formatter';
import { getCycleDiagnostics } from './diagnostics';
import { configureCycleDiagnostics, disposeCycleDiagnosticsWatcher } from './diagnostics';
import { clearWorkspaceDiagnostics, invalidateWorkspaceDiagnosticsScan, isWorkspaceDiagnosticsEnabled, scanWorkspaceDiagnostics, shouldPublishDiagnosticsForUri, updateWorkspaceDiagnosticsWatcher, validateWorkspaceFile, workspaceDiagnosticUris } from './diagnosticManager';
// Create a connection for the server.
// If --stdio flag is passed, use stdio transport; otherwise use IPC (default).
// This allows the server to work both as a VS Code extension and as a remote LSP server over WebSocket.
const useStdio = process.argv.includes('--stdio');
export const connection = useStdio
	? createConnection(ProposedFeatures.all, process.stdin, process.stdout)
	: createConnection(ProposedFeatures.all);

// Create a simple text document manager.
export const documents: TextDocuments<TextDocument> = new TextDocuments(TextDocument);

let hasConfigurationCapability = false;
let hasWorkspaceFolderCapability = false;
export let hasWatchedFilesCapability = false;
export let singleFileMode = false;
let rootPath: string | null;
let workspaceFolderUris: string[] | null = null;

/** Pending diagnostic updates, indexed by document URI. */
const diagnosticTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Delay used for frequent document changes before parsing and validating again. */
const DIAGNOSTIC_DELAY_MS = 200;

connection.onInitialize(async (params: InitializeParams) => {
	connection.console.log("Initializing ISG-CNC Language Server");
	const capabilities = params.capabilities;

	// save rootPath and convert it to normal fs-path
	const initializationOptions = params.initializationOptions as { workspaceMode?: string } | undefined;
	singleFileMode = initializationOptions?.workspaceMode === 'single-file';
	rootPath = singleFileMode ? null : params.rootUri;
	workspaceFolderUris = singleFileMode ? null : params.workspaceFolders?.map(wF => wF.uri) || null;
	if (rootPath) {
		rootPath = fileURLToPath(rootPath);
	}
	if (singleFileMode) {
		connection.console.info('Single-file mode active; workspace scans and cross-file lookups are disabled.');
	}

	// Does the client support the `workspace/configuration` request?
	// If not, we fall back using global settings.
	hasConfigurationCapability = !!(
		capabilities.workspace && !!capabilities.workspace.configuration
	);
	hasWorkspaceFolderCapability = !!(
		capabilities.workspace && !!capabilities.workspace.workspaceFolders
	);
	hasWatchedFilesCapability = !!(
		capabilities.workspace?.didChangeWatchedFiles?.dynamicRegistration
	);

	const result: InitializeResult = {
		capabilities: {
			textDocumentSync: TextDocumentSyncKind.Incremental,
			documentFormattingProvider: true,
			documentRangeFormattingProvider: true,
			definitionProvider: true,
			referencesProvider: true,
			completionProvider: {
				completionItem: {
					labelDetailsSupport: false
				},
				resolveProvider: false,
				triggerCharacters: ["=", "@", "\\", "[", "]", "(", ")"]
			},
			hoverProvider: true
		}
	};
	connection.console.log("ISG-CNC Language Server initialized");
	return result;
});

connection.onInitialized(async () => {
	if (hasConfigurationCapability) {
		// Register for all configuration changes.
		connection.client.register(DidChangeConfigurationNotification.type, undefined);
	}
	// change workspace folders when getting notification from client
	if (hasWorkspaceFolderCapability && !singleFileMode) {
		connection.workspace.onDidChangeWorkspaceFolders(_event => {
			const addedUris = _event.added.map(folder => folder.uri);
			const removedUris = _event.removed.map(folder => folder.uri);
			// add new folders to workspaceFolders
			if (workspaceFolderUris) {
				workspaceFolderUris.push(...addedUris);
			} else {
				workspaceFolderUris = addedUris;
			}
			// remove folders from workspaceFolders
			workspaceFolderUris = workspaceFolderUris.filter(folderUri => !removedUris.includes(folderUri));
			if (isWorkspaceDiagnosticsEnabled()) {
				void scanWorkspaceDiagnostics();
			}
		});
	}
	await updateConfig();
	connection.window.showInformationMessage("ISG-CNC Language Server started.");
});

/** Provides the "Go to Definition" functionality. Returns the location of the definition fitting to the specified position, null when no definition found. */
connection.onDefinition((docPos) => {
	try {
		const textDocument = documents.get(docPos.textDocument.uri);
		if (!textDocument) {
			return null;
		}
		const text = textDocument.getText();
		const position: Position = docPos.position;
		return parser.getDefinition(getParseResults(text), position, docPos.textDocument.uri, getRootPaths(), getOpenDocs()).definitionRanges;
	} catch (error) {
		connection.console.error("Getting definition failed: " + (error instanceof Error ? error.stack : String(error)));
		connection.window.showErrorMessage("Getting definition failed: " + getErrorMessage(error));
	}
});

/** Provides the "Go to References" functionality. Returns the locations of the references fitting to the specified position, null when no reference found. */
connection.onReferences(async (docPos) => {
	try {
		const textDocument = documents.get(docPos.textDocument.uri);
		if (!textDocument) {
			return null;
		}
		const text = textDocument.getText();
		const position: Position = docPos.position;
		const openFiles = new Map<string, string>();
		const allDocs = documents.all();
		for (const doc of allDocs) {
			openFiles.set(doc.uri, doc.getText());
		}

		const references = parser.getReferences(text, position, docPos.textDocument.uri, getRootPaths(), openFiles, connection);
		return references;
	} catch (error) {
		connection.console.error("Getting references failed: " + (error instanceof Error ? error.stack : String(error)));
		connection.window.showErrorMessage("Getting references failed: " + getErrorMessage(error));
	}
});

/**
 * Provides completion items with snippet insertion, based on the current position in the document.
 */
connection.onCompletion((docPos) => {
	try {
		const textDocument = documents.get(docPos.textDocument.uri);
		if (!textDocument) {
			return null;
		}
		const position: Position = docPos.position;
		return getCompletions(position, textDocument);
	} catch (error) {
		connection.console.error("Getting completions failed: " + (error instanceof Error ? error.stack : String(error)));
		connection.window.showErrorMessage("Getting completions failed: " + getErrorMessage(error));
	}
});

/** Provides the "Hover" functionality. Returns the hover information fitting to the specified position.*/
connection.onHover((docPos) => {
	try {
		const textDocument = documents.get(docPos.textDocument.uri);
		if (!textDocument) {
			return null;
		}
		const position: Position = docPos.position;
		const openDocs = getOpenDocs();
		return getHoverInformation(position, textDocument, getRootPaths(), openDocs);
	} catch (error) {
		connection.console.error("Getting hover information failed: " + (error instanceof Error ? error.stack : String(error)));
		connection.window.showErrorMessage("Getting hover information failed: " + getErrorMessage(error));
	}
});

connection.onDocumentFormatting((params) => {
	const document = documents.get(params.textDocument.uri);
	if (!document) {
		return [];
	}
	return getFormattingEdits(document, Range.create(LspPosition.create(0, 0), document.positionAt(document.getText().length)), params.options.tabSize);
});

connection.onDocumentRangeFormatting((params) => {
	const document = documents.get(params.textDocument.uri);
	if (!document) {
		return [];
	}
	return getFormattingEdits(document, params.range, params.options.tabSize);
});

function getFormattingEdits(document: TextDocument, range: Range, tabSize: number) {
	// if formatter disabled, cancel
	if (!config.getEnableFormatter()) {
		return [];
	}
	try {
		return provideDocumentFormattingEdits(document, range, tabSize);
	} catch (error) {
		const message = 'Error while parsing file: ' + getErrorMessage(error);
		connection.console.error(message);
		void connection.window.showErrorMessage(message);
		return [];
	}
}

function getOpenDocs(): Map<string, TextDocument> {
	const openDocs = new Map<string, TextDocument>();
	const allDocs = documents.all();
	for (const doc of allDocs) {
		openDocs.set(doc.uri, doc);
	}
	return openDocs;
}

documents.onDidOpen(event => {
	// Validate newly opened documents so diagnostics are available without waiting for an edit.
	// The document's editor buffer now owns diagnostics instead of the workspace scan.
	workspaceDiagnosticUris.delete(event.document.uri);
	scheduleCycleDiagnostics(event.document);
});

documents.onDidChangeContent(event => {
	// Debouncing keeps parsing out of the keystroke's incremental-change hot path.
	scheduleCycleDiagnostics(event.document);
});

documents.onDidClose(event => {
	// Cancel pending work and remove diagnostics for documents that are no longer open.
	const timer = diagnosticTimers.get(event.document.uri);
	if (timer) {
		clearTimeout(timer);
		diagnosticTimers.delete(event.document.uri);
	}
	if (isWorkspaceDiagnosticsEnabled()) {
		void validateWorkspaceFile(event.document.uri);
	} else {
		void connection.sendDiagnostics({ uri: event.document.uri, diagnostics: [] });
	}
});

/**
 * Schedules cycle-parameter validation for a document after the diagnostic debounce delay.
 *
 * A new schedule cancels any pending validation for the same URI. The captured document version
 * prevents stale work from publishing diagnostics after another edit has arrived.
 *
 * @param document The latest open document version to validate.
 */
function scheduleCycleDiagnostics(document: TextDocument) {
	// Group consecutive edits so parsing and publishing do not run for every change.
	const existingTimer = diagnosticTimers.get(document.uri);
	if (existingTimer) {
		clearTimeout(existingTimer);
	}
	const version = document.version;
	diagnosticTimers.set(document.uri, setTimeout(() => {
		diagnosticTimers.delete(document.uri);

		// Confirm that the document still exists and that no newer version superseded this schedule.
		const currentDocument = documents.get(document.uri);
		if (!currentDocument || currentDocument.version !== version) {
			return;
		}
		try {
			if (!shouldPublishDiagnosticsForUri(currentDocument.uri)) {
				void connection.sendDiagnostics({
					uri: currentDocument.uri,
					version: currentDocument.version,
					diagnostics: []
				});
				return;
			}
			// Publishing the version allows the client to discard results that have become stale.
			void connection.sendDiagnostics({
				uri: currentDocument.uri,
				version: currentDocument.version,
				diagnostics: getCycleDiagnostics(currentDocument)
			});
		} catch (error) {
			// Parsing incomplete text while editing should not leave old diagnostics displayed.
			connection.console.warn("Validating cycle parameters failed while editing: " + getErrorMessage(error));
			void connection.sendDiagnostics({
				uri: currentDocument.uri,
				version: currentDocument.version,
				diagnostics: []
			});
		}
	}, DIAGNOSTIC_DELAY_MS));
}

connection.onDidChangeWatchedFiles(event => {
	if (!isWorkspaceDiagnosticsEnabled()) {
		return;
	}

	for (const change of event.changes) {
		// Open documents are handled by didChangeContent and may contain unsaved text.
		if (documents.get(change.uri)) {
			continue;
		}
		if (change.type === FileChangeType.Deleted) {
			workspaceDiagnosticUris.delete(change.uri);
			void connection.sendDiagnostics({ uri: change.uri, diagnostics: [] });
		} else if (change.uri.endsWith('/.isg-cnc-ignore')) {
			// Ignore-rule changes can add and remove many files from the diagnostic scope.
			void scanWorkspaceDiagnostics();
		} else {
			void validateWorkspaceFile(change.uri);
		}
	}
});

// Make the text document manager listen on the connection
// for open, change and close text document events
documents.listen(connection);

// Listen on the connection
connection.listen();

/**
 * Returns the rootPaths of the workspace. 
 * If the workspace has multiple folders, the rootPaths are the paths of the folders. 
 * If the client did not provide worksspaceFolders the given rootPath is returned. 
 * If no folder is open, null is returned.
 * @returns rootPaths of the workspace
 */
export function getRootPaths() {
	if (singleFileMode) {
		return null;
	}
	let rootPaths: string[] | null;
	if (workspaceFolderUris) {
		rootPaths = workspaceFolderUris.map(folder => fileURLToPath(folder));
	} else if (rootPath) {
		rootPaths = [rootPath];
	} else {
		rootPaths = null;
	}
	return rootPaths;
}


connection.onDidChangeConfiguration(async () => {
	await updateConfig();
});

connection.onShutdown(() => {
	disposeCycleDiagnosticsWatcher();
	invalidateWorkspaceDiagnosticsScan();
	for (const timer of diagnosticTimers.values()) {
		clearTimeout(timer);
	}
	diagnosticTimers.clear();
});

/**
 * Fetches the workspace configuration and updates the languageIDs associated with the isg-cnc language.
 */
async function updateConfig() {
	// update settings
	const oldDocuPath = config.getDocumentationPathWithLocale();
	const oldCycleSnippetFormatting = config.getCycleSnippetFormatting();
	const oldExtensionForCycles = config.getExtensionForCycles();
	const oldWorkspaceDiagnosticsEnabled = isWorkspaceDiagnosticsEnabled();

	// update settings
	const workspaceConfig = await connection.workspace.getConfiguration();
	// on no response, give warning and skip updating settings
	if (!workspaceConfig) {
		connection.window.showWarningMessage("Failed to fetch workspace configuration. Using previous settings.");
		return;
	}

	config.updateSettings(workspaceConfig);
	await updateWorkspaceDiagnosticsWatcher();
	if (isWorkspaceDiagnosticsEnabled()) {
		void scanWorkspaceDiagnostics();
	} else if (oldWorkspaceDiagnosticsEnabled) {
		clearWorkspaceDiagnostics();
	}
	try {
		configureCycleDiagnostics(
			config.getCycleDiagnosticsPath(),
			getRootPaths(),
			() => {
				connection.console.info("Reloaded custom cycle diagnostics metadata.");
				documents.all().forEach(scheduleCycleDiagnostics);
				if (isWorkspaceDiagnosticsEnabled()) {
					void scanWorkspaceDiagnostics();
				}
			},
			error => {
				const message = "Failed to reload custom cycle diagnostics metadata: " + getErrorMessage(error);
				connection.console.error(message);
				void connection.window.showErrorMessage(message);
			}
		);
	} catch (error) {
		const message = "Failed to load custom cycle diagnostics metadata: " + getErrorMessage(error);
		connection.console.error(message);
		void connection.window.showErrorMessage(message);
	}
	// Locale changes can alter diagnostic messages for every currently open document.
	documents.all().forEach(scheduleCycleDiagnostics);

	// if a setting, relevant for cycle settings is changed, update the cycle completions
	if (
		oldDocuPath !== config.getDocumentationPathWithLocale() ||
		oldCycleSnippetFormatting !== config.getCycleSnippetFormatting() ||
		oldExtensionForCycles !== config.getExtensionForCycles()
	) {
		updateStaticCycleCompletions();
	}
	// if docupath changed, update general completions
	if (oldDocuPath !== config.getDocumentationPathWithLocale()) {
		updateStaticGeneralCompletions();
	}
}

export function getErrorMessage(error: unknown): string {
	if (error instanceof Error) {
		return error.message ?? String(error);
	}
	return String(error);
}


