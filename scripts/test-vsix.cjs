const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const yauzl = require("yauzl");

const repositoryRoot = path.resolve(__dirname, "..");
const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vscode-isg-cnc-vsix-"));
const vsixPath = path.join(temporaryRoot, "extension.vsix");
const extractPath = path.join(temporaryRoot, "extracted");

/**
 * Runs the VSIX packaging smoke test end to end.
 *
 * The package is tested outside the repository so the language server cannot accidentally
 * resolve dependencies from workspace `node_modules`.
 *
 * @returns A promise that resolves after the packaged server completes initialization and shutdown.
 */
async function main() {
    runPackage();
    await extractVsix();
    await initializePackagedServer();
    console.log("VSIX smoke test passed.");
}

/**
 * Builds the production VSIX with the same packaging command used for release.
 *
 * @throws When `vsce package` exits unsuccessfully.
 */
function runPackage() {
    const vsceCommand = path.join(path.dirname(require.resolve("@vscode/vsce/package.json")), "vsce");
    const result = spawnSync(
        process.execPath,
        [vsceCommand, "package", "--out", vsixPath],
        { cwd: repositoryRoot, stdio: "inherit" }
    );
    if (result.status !== 0) {
        throw new Error(`vsce package failed with exit code ${result.status}.`);
    }
}

/**
 * Extracts the generated VSIX into the temporary test directory.
 *
 * Entry paths are validated before writing to prevent archive entries from escaping the target.
 *
 * @returns A promise that resolves after every archive entry has been extracted.
 */
function extractVsix() {
    return new Promise((resolve, reject) => {
        yauzl.open(vsixPath, { lazyEntries: true }, (openError, archive) => {
            if (openError) {
                reject(openError);
                return;
            }
            archive.readEntry();
            archive.on("entry", entry => {
                const destination = path.resolve(extractPath, entry.fileName);
                // ZIP paths are untrusted; reject entries that resolve outside the extraction root.
                if (!destination.startsWith(path.resolve(extractPath) + path.sep)) {
                    reject(new Error(`Unsafe VSIX entry: ${entry.fileName}`));
                    archive.close();
                    return;
                }
                if (/\/$/.test(entry.fileName)) {
                    fs.mkdirSync(destination, { recursive: true });
                    archive.readEntry();
                    return;
                }
                fs.mkdirSync(path.dirname(destination), { recursive: true });
                archive.openReadStream(entry, (streamError, stream) => {
                    if (streamError) {
                        reject(streamError);
                        archive.close();
                        return;
                    }
                    const output = fs.createWriteStream(destination);
                    stream.on("error", reject);
                    output.on("error", reject);
                    output.on("close", () => archive.readEntry());
                    stream.pipe(output);
                });
            });
            archive.on("end", resolve);
            archive.on("error", reject);
        });
    });
}

/**
 * Starts the language server from the extracted VSIX and performs a minimal LSP lifecycle.
 *
 * A successful result requires an initialize response with capabilities, a shutdown response,
 * and a clean process exit.
 *
 * @returns A promise that resolves after the packaged server exits cleanly.
 */
function initializePackagedServer() {
    return new Promise((resolve, reject) => {
        const serverPath = path.join(extractPath, "extension", "out", "server", "src", "server.js");
        const server = spawn(process.execPath, [serverPath, "--stdio"], {
            cwd: path.dirname(serverPath),
            stdio: ["pipe", "pipe", "pipe"]
        });
        const stderr = [];
        let stdout = Buffer.alloc(0);
        let initializeComplete = false;
        let shutdownComplete = false;

        const timeout = setTimeout(() => {
            reject(new Error(`Packaged server timed out. stderr: ${stderr.join("")}`));
            server.kill();
        }, 15000);

        server.stderr.on("data", data => stderr.push(data.toString()));
        server.stdout.on("data", data => {
            // Node streams can split one LSP frame across arbitrary chunks, so retain all leftovers.
            stdout = Buffer.concat([stdout, data]);
            while (true) {
                const headerEnd = stdout.indexOf("\r\n\r\n");
                if (headerEnd < 0) {
                    return;
                }
                const header = stdout.slice(0, headerEnd).toString("ascii");
                const lengthMatch = /Content-Length:\s*(\d+)/i.exec(header);
                if (!lengthMatch) {
                    reject(new Error(`Invalid LSP header from packaged server: ${header}`));
                    return;
                }
                const contentStart = headerEnd + 4;
                const contentLength = Number(lengthMatch[1]);
                if (stdout.length < contentStart + contentLength) {
                    return;
                }
                // Consume exactly one Content-Length frame before attempting to parse another one.
                const message = JSON.parse(stdout.slice(contentStart, contentStart + contentLength).toString("utf8"));
                stdout = stdout.slice(contentStart + contentLength);
                if (message.id === 1 && message.result?.capabilities) {
                    initializeComplete = true;
                    sendMessage(server.stdin, {
                        jsonrpc: "2.0",
                        method: "initialized",
                        params: {}
                    });
                    sendMessage(server.stdin, {
                        jsonrpc: "2.0",
                        id: 2,
                        method: "shutdown",
                        params: null
                    });
                } else if (message.id === 2) {
                    shutdownComplete = true;
                    sendMessage(server.stdin, {
                        jsonrpc: "2.0",
                        method: "exit",
                        params: null
                    });
                }
            }
        });
        server.on("error", reject);
        server.on("exit", code => {
            clearTimeout(timeout);
            if (!initializeComplete || !shutdownComplete || code !== 0) {
                reject(new Error(
                    `Packaged server smoke test failed (exit ${code}). stderr: ${stderr.join("")}`
                ));
            } else {
                resolve();
            }
        });

        sendMessage(server.stdin, {
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
                processId: null,
                rootUri: null,
                capabilities: {},
                workspaceFolders: null
            }
        });
    });
}

/**
 * Writes one JSON-RPC message using the Language Server Protocol Content-Length framing.
 *
 * @param stream The writable server input stream.
 * @param message The JSON-RPC message to send.
 */
function sendMessage(stream, message) {
    const json = JSON.stringify(message);
    stream.write(`Content-Length: ${Buffer.byteLength(json, "utf8")}\r\n\r\n${json}`);
}

main()
    .catch(error => {
        // Let the process report failure to CI while still cleaning up the temporary package.
        console.error(error);
        process.exitCode = 1;
    })
    .finally(() => {
        fs.rmSync(temporaryRoot, { recursive: true, force: true });
    });
