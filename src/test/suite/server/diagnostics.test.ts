import * as assert from "assert";
import { TextDocument } from "vscode-languageserver-textdocument";
import { DiagnosticSeverity } from "vscode-languageserver";
import * as vscode from "vscode";
import { getCycleDiagnostics } from "../../../../server/src/diagnostics";
import { getParseResults } from "../../../../server/src/parsingResults";
import { findMatchesWithinPrgTree } from "../../../../server/src/parserSearching";
import { MatchType } from "../../../../server/src/matchTypes";

suite("Cycle parameter diagnostics", () => {
    test("parser exposes cycle parameter values as matches", () => {
        const parseResults = getParseResults(
            "L CYCLE [NAME=SysCalibBacklash1 @P2=-1 @P64=V.L.Axis]"
        );
        const values = findMatchesWithinPrgTree(
            parseResults.results.fileTree,
            [MatchType.cycleParameterValue]
        );

        assert.deepStrictEqual(values.map(value => value.text), ["-1", "V.L.Axis"]);
        assert.deepStrictEqual(
            values.map(value => ({
                start: value.location.start.offset,
                end: value.location.end.offset
            })),
            [{ start: 36, end: 38 }, { start: 44, end: 52 }]
        );
    });

    test("accepts valid literal and variable values", () => {
        assert.deepStrictEqual(getDiagnostics("L CYCLE [NAME=SysCalibBacklash1 @P2=1 @P64=0]"), []);
        assert.deepStrictEqual(getDiagnostics("L CYCLE [NAME=SysCalibBacklash1 @P2=V.L.Diameter]"), []);
    });

    test("marks the complete call when a required parameter is missing", () => {
        const text = "L CYCLE [NAME=SysCalibBacklash1 @P64=0]";
        const diagnostics = getDiagnostics(text);

        assert.strictEqual(diagnostics.length, 1);
        assert.strictEqual(diagnostics[0].code, "cycle-missing-required-parameter");
        assert.strictEqual(diagnostics[0].range.start.character, 0);
        assert.strictEqual(diagnostics[0].range.end.character, text.length);
        assert.strictEqual(typeof diagnostics[0].message, "string");
        assert.ok((diagnostics[0].message as string).includes("@P2"));
    });

    test("recovers cycle calls without a closing bracket", () => {
        const text = "L CYCLE [NAME=SysCalibBacklash1.ecy @P2=0\nG1 X0";
        const diagnostics = getDiagnostics(text);

        assert.ok(diagnostics.some(item => item.code === "cycle-missing-closing-bracket"));
        assert.ok(diagnostics.some(item => item.code === "cycle-parameter-value"));
    });

    test("recovers multiline cycle calls without a closing bracket", () => {
        const text = "L CYCLE [NAME=SysCalibBacklash1.ecy \\\n  @P2=0";
        const diagnostics = getDiagnostics(text);

        assert.ok(diagnostics.some(item => item.code === "cycle-missing-closing-bracket"));
        assert.ok(diagnostics.some(item => item.code === "cycle-parameter-value"));
    });

    test("marks only an unknown parameter", () => {
        const text = "L CYCLE [NAME=SysCalibBacklash1 @P2=1 @P999=5]";
        const [diagnostic] = getDiagnostics(text);

        assert.strictEqual(diagnostic.code, "cycle-unknown-parameter");
        assert.strictEqual(diagnostic.range.start.character, text.indexOf("@P999"));
        assert.strictEqual(diagnostic.range.end.character, text.indexOf("@P999") + "@P999".length);
    });

    test("marks only an invalid parameter value", () => {
        const invalidValues = [
            { value: "-1", code: "cycle-parameter-value" },
            { value: "0", code: "cycle-parameter-value" }
        ];

        for (const invalid of invalidValues) {
            const text = `L CYCLE [NAME=SysCalibBacklash1 @P2=${invalid.value}]`;
            const diagnostics = getDiagnostics(text);
            const diagnostic = diagnostics.find(item => item.code === invalid.code);
            assert.ok(diagnostic);
            assert.strictEqual(diagnostic.severity, DiagnosticSeverity.Error);
            assert.strictEqual(diagnostic.range.start.character, text.indexOf(invalid.value));
            assert.strictEqual(diagnostic.range.end.character, text.indexOf(invalid.value) + invalid.value.length);
        }
    });

    test("uses discrete restrictions and secondary ranges", () => {
        assert.deepStrictEqual(getDiagnostics("L CYCLE [NAME=SysMeasWcs1 @P7=5]")
            .filter(item => item.code === "cycle-parameter-value"), []);
        assert.deepStrictEqual(getDiagnostics("L CYCLE [NAME=SysMeasWcs1 @P7=53]")
            .filter(item => item.code === "cycle-parameter-value"), []);

        const diagnostics = getDiagnostics("L CYCLE [NAME=SysMeasWcs1 @P7=10]")
            .filter(item => item.code === "cycle-parameter-value");
        assert.strictEqual(diagnostics.length, 1);
    });

    test("reports missing values and values with the wrong literal type", () => {
        const missing = getDiagnostics("L CYCLE [NAME=SysCalibBacklash1 @P2=]");
        assert.ok(missing.some(item => item.code === "cycle-missing-parameter-value"));

        const wrongType = getDiagnostics("L CYCLE [NAME=SysCalibBacklash1 @P2=\"12\"]");
        assert.ok(wrongType.some(item => item.code === "cycle-parameter-value"));
    });

    test("uses exact value ranges for multiline cycle calls", () => {
        const text = "L CYCLE [NAME=SysCalibBacklash1.ecy \\\n  @P2 = -1]";
        const diagnostic = getDiagnostics(text).find(item => item.code === "cycle-parameter-value");

        assert.ok(diagnostic);
        assert.deepStrictEqual(diagnostic.range.start, { line: 1, character: 8 });
        assert.deepStrictEqual(diagnostic.range.end, { line: 1, character: 10 });
    });

    test("publishes diagnostics to VS Code", async () => {
        const document = await vscode.workspace.openTextDocument({
            language: "isg-cnc",
            content: "L CYCLE [NAME=SysCalibBacklash1 @P2=-1]"
        });
        await vscode.window.showTextDocument(document);

        const diagnostics = await waitForDiagnostics(document.uri);
        assert.ok(diagnostics.some(item => item.source === "isg-cnc"
            && item.range.start.character === document.getText().indexOf("-1")));

        await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    });
});

function getDiagnostics(text: string) {
    return getCycleDiagnostics(TextDocument.create("file:///test.nc", "isg-cnc", 1, text));
}

async function waitForDiagnostics(uri: vscode.Uri): Promise<readonly vscode.Diagnostic[]> {
    const timeout = Date.now() + 3000;
    while (Date.now() < timeout) {
        const diagnostics = vscode.languages.getDiagnostics(uri);
        if (diagnostics.length > 0) {
            return diagnostics;
        }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    return vscode.languages.getDiagnostics(uri);
}
