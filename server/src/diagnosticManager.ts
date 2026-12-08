import { DidChangeWatchedFilesNotification, Disposable } from 'vscode-languageserver';
import { hasWatchedFilesCapability, singleFileMode, connection, documents, getErrorMessage, getRootPaths } from './server';
import { fileURLToPath, pathToFileURL } from 'url';
import * as config from './config';
import { WorkspaceIgnorer } from './fileSystem';
import * as fs from 'node:fs/promises';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { getCycleDiagnostics } from './diagnostics';
import * as path from 'path';

/** Closed files whose diagnostics are currently owned by the workspace scan. */
export const workspaceDiagnosticUris = new Set<string>();
let watchedFilesRegistration: Promise<Disposable> | null = null;
/** Invalidates asynchronous scans when the configuration or workspace changes again. */
let workspaceScanGeneration = 0;


export async function updateWorkspaceDiagnosticsWatcher(): Promise<void> {
  if (!hasWatchedFilesCapability || singleFileMode) {
    return;
  }
  const analyzeClosedFiles = isWorkspaceDiagnosticsEnabled();
  if (analyzeClosedFiles && !watchedFilesRegistration) {
    // Watch broadly and filter below so custom file associations are honored too.
    watchedFilesRegistration = connection.client.register(
      DidChangeWatchedFilesNotification.type,
      { watchers: [{ globPattern: '**/*' }] }
    );
    await watchedFilesRegistration;
  } else if (!analyzeClosedFiles && watchedFilesRegistration) {
    const registration = watchedFilesRegistration;
    watchedFilesRegistration = null;
    (await registration).dispose();
  }
}

export async function scanWorkspaceDiagnostics(): Promise<void> {
  // A newer scan/configuration invalidates results from any older asynchronous scan.
  const scanGeneration = ++workspaceScanGeneration;
  const roots = getRootPaths();
  if (!roots || !isWorkspaceDiagnosticsEnabled()) {
    clearWorkspaceDiagnostics();
    return;
  }

  const fileUris = new Set<string>();
  for (const { workspaceRoot, diagnosticRoot } of getDiagnosticRoots(roots)) {
    try {
      for (const filePath of config.getAllNotIgnoredCncFilePathsInRoot(
        workspaceRoot,
        diagnosticRoot,
        new WorkspaceIgnorer(workspaceRoot)
      )) {
        fileUris.add(pathToFileURL(filePath).toString());
      }
    } catch (error) {
      connection.console.warn(`Skipping workspace diagnostic scan for ${diagnosticRoot}: ${getErrorMessage(error)}`);
    }
  }

  for (const uri of workspaceDiagnosticUris) {
    // Remove Problems entries for files that left the configured scope.
    if (!fileUris.has(uri) && !documents.get(uri)) {
      workspaceDiagnosticUris.delete(uri);
      void connection.sendDiagnostics({ uri, diagnostics: [] });
    }
  }

  let processed = 0;
  for (const uri of fileUris) {
    if (scanGeneration !== workspaceScanGeneration) {
      return;
    }
    if (!documents.get(uri)) {
      await validateWorkspaceFile(uri, scanGeneration);
    }
    processed++;
    if (processed % 25 === 0) {
      // Yield periodically so a large scan does not monopolize the language server.
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }
}
export async function validateWorkspaceFile(uri: string, scanGeneration?: number): Promise<void> {
  if (!isWorkspaceDiagnosticsEnabled()) {
    return;
  }
  let filePath: string;
  try {
    filePath = fileURLToPath(uri);
  } catch (error) {
    connection.console.warn(`Cannot validate non-file URI ${uri}: ${getErrorMessage(error)}`);
    return;
  }

  const roots = getRootPaths();
  const workspaceRoot = roots?.find(candidate => pathIsInside(candidate, filePath));
  if (!workspaceRoot ||
    !config.isCncFile(filePath) ||
    !isFileInDiagnosticRoot(filePath, workspaceRoot) ||
    new WorkspaceIgnorer(workspaceRoot).ignores(filePath)) {
    workspaceDiagnosticUris.delete(uri);
    void connection.sendDiagnostics({ uri, diagnostics: [] });
    return;
  }

  try {
    const content = await fs.readFile(filePath, 'utf8');
    // Do not overwrite diagnostics for an opened buffer or publish stale scan results.
    if (!isWorkspaceDiagnosticsEnabled() ||
      documents.get(uri) ||
      (scanGeneration !== undefined && scanGeneration !== workspaceScanGeneration)) {
      return;
    }
    const document = TextDocument.create(uri, 'isg-cnc', 0, content);
    workspaceDiagnosticUris.add(uri);
    void connection.sendDiagnostics({ uri, diagnostics: getCycleDiagnostics(document) });
  } catch (error) {
    const code = error as NodeJS.ErrnoException;
    if (code.code !== 'ENOENT') {
      connection.console.warn(`Cannot validate ${filePath}: ${getErrorMessage(error)}`);
    }
    workspaceDiagnosticUris.delete(uri);
    void connection.sendDiagnostics({ uri, diagnostics: [] });
  }
}
export function getDiagnosticRoots(workspaceRoots: string[]): Array<{ workspaceRoot: string; diagnosticRoot: string; }> {
  if (config.getDiagnosticsMode() === config.DiagnosticsMode.workspace) {
    return workspaceRoots.map(workspaceRoot => ({ workspaceRoot, diagnosticRoot: workspaceRoot }));
  }

  const roots: Array<{ workspaceRoot: string; diagnosticRoot: string; }> = [];
  for (const workspaceRoot of workspaceRoots) {
    for (const directory of config.getDiagnosticsDirectories()) {
      // Both path styles must be rejected because a POSIX host may receive Windows paths.
      if (path.isAbsolute(directory) || path.win32.isAbsolute(directory)) {
        connection.console.warn(
          `Ignoring absolute diagnostics directory: ${directory}`
        );
        continue;
      }
      const diagnosticRoot = path.resolve(workspaceRoot, directory);
      if (!pathIsInside(workspaceRoot, diagnosticRoot)) {
        connection.console.warn(
          `Ignoring diagnostics directory outside workspace root: ${directory}`
        );
        continue;
      }
      roots.push({ workspaceRoot, diagnosticRoot });
    }
  }
  return roots;
}
export function isFileInDiagnosticRoot(filePath: string, workspaceRoot: string): boolean {
  return getDiagnosticRoots([workspaceRoot]).some(({ diagnosticRoot }) => pathIsInside(diagnosticRoot, filePath)
  );
}
/**
 * Open files use the same scope as closed files; selectedDirectories is intentionally exclusive.
 */
export function shouldPublishDiagnosticsForUri(uri: string): boolean {
  // Single-file clients have no workspace folders to match and always analyze their open buffer.
  if (singleFileMode) {
    return true;
  }
  if (config.getDiagnosticsMode() !== config.DiagnosticsMode.selectedDirectories) {
    return true;
  }
  try {
    const filePath = fileURLToPath(uri);
    const workspaceRoot = getRootPaths()?.find(root => pathIsInside(root, filePath));
    return !!workspaceRoot && isFileInDiagnosticRoot(filePath, workspaceRoot);
  } catch {
    return false;
  }
}
export function isWorkspaceDiagnosticsEnabled(): boolean {
  return config.shouldAnalyzeClosedFiles(singleFileMode);
}

export function pathIsInside(root: string, candidate: string): boolean {
  const relativePath = path.relative(root, candidate);
  return relativePath === '' || (!relativePath.startsWith(`..${path.sep}`) && relativePath !== '..' && !path.isAbsolute(relativePath));
}

export function clearWorkspaceDiagnostics(): void {
  workspaceScanGeneration++;
  for (const uri of workspaceDiagnosticUris) {
    void connection.sendDiagnostics({ uri, diagnostics: [] });
  }
  workspaceDiagnosticUris.clear();
}

/** Stops an in-progress scan without publishing diagnostic changes during server shutdown. */
export function invalidateWorkspaceDiagnosticsScan(): void {
  workspaceScanGeneration++;
}

