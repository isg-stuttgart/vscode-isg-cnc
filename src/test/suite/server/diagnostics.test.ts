import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { TextDocument } from "vscode-languageserver-textdocument";
import { DiagnosticSeverity } from "vscode-languageserver";
import * as vscode from "vscode";
import {
    configureCycleDiagnostics,
    getCycleDiagnostics,
    getWatchedCycleDiagnosticsPath
} from "../../../../server/src/diagnostics";
import { getVariableStateAt, VariableDataType } from "../../../../server/src/variableTracking";
import { Locale, updateSettings } from "../../../../server/src/config";
import { getParseResults } from "../../../../server/src/parsingResults";
import { findMatchesWithinPrgTree } from "../../../../server/src/parserSearching";
import { MatchType } from "../../../../server/src/matchTypes";
import { ArithmeticCertainty } from "../../../../server/src/arithmeticExpressions";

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

    test("parser exposes variable assignments and declaration values as matches", () => {
        const parseResults = getParseResults(
            "#VAR\nV.L.X : REAL = 5\n#ENDVAR\nV.L.X = 0"
        );
        const declarations = findMatchesWithinPrgTree(
            parseResults.results.fileTree,
            [MatchType.varDeclaration]
        );
        const assignments = findMatchesWithinPrgTree(
            parseResults.results.fileTree,
            [MatchType.variableAssignment]
        );
        const values = findMatchesWithinPrgTree(
            parseResults.results.fileTree,
            [MatchType.variableAssignmentValue]
        );
        const types = findMatchesWithinPrgTree(
            parseResults.results.fileTree,
            [MatchType.variableType]
        );

        assert.strictEqual(declarations[0].name, "V.L.X");
        assert.strictEqual(assignments[0].name, "V.L.X");
        assert.deepStrictEqual(values.map(value => value.text.trim()), ["5", "0"]);
        assert.deepStrictEqual(types.map(type => type.text), ["REAL"]);
    });

    test("parser retains array dimensions and index expressions", () => {
        const parseResults = getParseResults([
            "#VAR",
            "V.L.Values[2][3] : REAL = [10, 20, 30, 40, 50, 60]",
            "P20[4] = [1, 2, 3, 4]",
            "#ENDVAR",
            "V.L.Values[1][P1 + 1] = 42",
            "P20[2] = V.L.Values[0][1]"
        ].join("\n"));
        const declarations = findMatchesWithinPrgTree(
            parseResults.results.fileTree,
            [MatchType.varDeclaration]
        );
        const assignments = findMatchesWithinPrgTree(
            parseResults.results.fileTree,
            [MatchType.variableAssignment, MatchType.programParameterAssignment]
        );

        // The full source remains on the match, while the base symbol is kept in `name`.
        // This separation lets definition lookup use V.L.Values/P20 and value tracking use [indices].
        assert.deepStrictEqual(declarations.map(match => match.text), [
            "V.L.Values[2][3] : REAL = [10, 20, 30, 40, 50, 60]",
            "P20[4] = [1, 2, 3, 4]"
        ]);
        assert.deepStrictEqual(assignments.map(match => match.name), [
            "V.L.Values",
            "P20"
        ]);
        assert.deepStrictEqual(assignments.map(match => match.content[0].text), [
            "V.L.Values[1][P1 + 1]",
            "P20[2]"
        ]);
    });

    test("accepts valid literal and variable values", () => {
        assert.deepStrictEqual(getDiagnostics("L CYCLE [NAME=SysCalibBacklash1 @P2=1 @P64=0]"), []);
        assert.deepStrictEqual(getDiagnostics("L CYCLE [NAME=SysCalibBacklash1 @P2=V.L.Diameter]"), []);
    });

    test("uses cycle metadata configured by file path", () => {
        const customCycles = JSON.parse(`[
            {
                "Name": "CustomCycle",
                "DescriptionDictionary": {
                    "en-US": "Custom cycle",
                    "de-DE": "Benutzerdefinierter Zyklus"
                },
                "License": "None",
                "SubCycles": [],
                "Version": "1",
                "ParameterList": [{
                    "Name": "P7",
                    "DescriptionDictionary": {
                        "en-US": "Custom parameter",
                        "de-DE": "Benutzerdefinierter Parameter"
                    },
                    "DependencyList": [],
                    "RequirementDictionary": {
                        "Min": "2",
                        "Max": "4",
                        "Required": "true",
                        "NotZero": "false",
                        "Type": "integer",
                        "ValueRestriction": []
                    }
                }]
            }
        ]`);
        const metadataPath = path.join(process.cwd(), "cycleDiagnostics-custom.json");
        try {
            fs.writeFileSync(metadataPath, JSON.stringify(customCycles), "utf8");
            configureCycleDiagnostics(metadataPath, null);
            const valid = getDiagnostics("L CYCLE [NAME=CustomCycle @P7=3]");
            const invalid = getDiagnostics("L CYCLE [NAME=CustomCycle @P7=5]");
            assert.deepStrictEqual(valid, []);
            assert.ok(invalid.some(item => item.code === "cycle-parameter-value"));
        } finally {
            configureCycleDiagnostics("", null);
            fs.rmSync(metadataPath, { force: true });
        }
    });

    test("evaluates variable expressions in cycle parameter values", () => {
        const text = [
            "#VAR",
            "V.L.Diameter : REAL = 0",
            "#ENDVAR",
            "L CYCLE [NAME=SysCalibBacklash1.ecy @P2=[V.L.Diameter+25]]",
            "L CYCLE [NAME=SysCalibBacklash1.ecy @P2=[10+15]*2]"
        ].join("\n");

        const parseResults = getParseResults(text);
        const values = findMatchesWithinPrgTree(
            parseResults.results.fileTree,
            [MatchType.cycleParameterValue]
        );
        const placeholders = findMatchesWithinPrgTree(
            parseResults.results.fileTree,
            [MatchType.cycleParameterPlaceholder]
        );

        assert.deepStrictEqual(
            values.map(value => value.text),
            ["[V.L.Diameter+25]", "[10+15]*2"]
        );
        assert.deepStrictEqual(placeholders, []);
        assert.deepStrictEqual(getDiagnostics(text), []);
    });

    test("treats indexed unknown values as runtime expressions", () => {
        const text = "L CYCLE [NAME=SysCalibBacklash1.ecy @P2=Array[1]]";
        const diagnostics = getDiagnostics(text)
            .filter(item => item.code === "cycle-parameter-value");

        assert.deepStrictEqual(diagnostics, []);
    });

    test("tracks P parameters and expressions before cycle calls", () => {
        const text = [
            "N10 P10 = 10",
            "N20 P11 = P10 * 2",
            "L CYCLE [NAME=SysCalibBacklash1.ecy @P2=P11+5]"
        ].join("\n");

        assert.deepStrictEqual(getDiagnostics(text), []);
    });

    test("uses arithmetic precedence and brackets", () => {
        const expressions = [
            "P1=1+2*3",
            "P2=[1+2]*3",
            "P3=2**3",
            "P4=11 MOD 3",
            "P5=1 & 3",
            "P6=TRUE AND FALSE"
        ].join("\n");
        const parseResults = getParseResults(expressions);
        const expressionsFound = findMatchesWithinPrgTree(
            parseResults.results.fileTree,
            [MatchType.arithmeticExpression]
        );

        assert.strictEqual(expressionsFound.length, 6);
        assert.deepStrictEqual(getDiagnostics(expressions), []);
    });

    test("reports function domain errors inside and outside cycle calls", () => {
        const expressionDiagnostic = getDiagnostics("P1=SQRT[0]")
            .find(item => item.code === "arithmetic-expression-domain");
        const cycleDiagnostic = getDiagnostics(
            "L CYCLE [NAME=SysCalibBacklash1.ecy @P2=LN[0]]"
        ).find(item => item.code === "cycle-parameter-value");

        assert.ok(expressionDiagnostic);
        assert.ok((expressionDiagnostic.message as string).includes("SQRT"));
        assert.ok(cycleDiagnostic);
        assert.ok((cycleDiagnostic.message as string).includes("LN"));
    });

    test("localizes arithmetic expression errors", () => {
        const originalLocale = Locale.en;
        try {
            updateSettings({
                "isg-cnc": {
                    documentationPath: "",
                    extensionForCycles: ".ecy",
                    locale: "de-DE",
                    cycleSnippetFormatting: "multi-line"
                },
                files: { associations: {} }
            });
            const diagnostic = getDiagnostics("P1=SQRT[0]")
                .find(item => item.code === "arithmetic-expression-domain");
            assert.ok((diagnostic?.message as string).includes("größer als 0"));
        } finally {
            updateSettings({
                "isg-cnc": {
                    documentationPath: "",
                    extensionForCycles: ".ecy",
                    locale: originalLocale,
                    cycleSnippetFormatting: "multi-line"
                },
                files: { associations: {} }
            });
        }
    });

    test("tracks declared variable data type as enum", () => {
        const text = "#VAR\nV.L.NAME : STRING[20] = \"value\"\n#ENDVAR\nXV.L.NAME";
        const state = getVariableStateAt(
            getParseResults(text),
            "V.L.NAME",
            { line: 3, character: 2 }
        );

        assert.strictEqual(state.values[0].declaredType, VariableDataType.string);
        assert.strictEqual(state.values[0].declaredStringLength, 20);
    });

    test("tracks multidimensional V- and P-array elements", () => {
        const text = [
            "#VAR",
            "V.L.Values[2][3] : REAL = [1, 2, 3, 4, 5, 6]",
            "P20[2] = [10, 20]",
            "P1 = 0",
            "#ENDVAR",
            "P1 = 1",
            "V.L.Values[1][P1 + 1] = 42",
            "P20[P1] = V.L.Values[1][0]"
        ].join("\n");
        const parseResults = getParseResults(text);
        const position = { line: 7, character: 35 };

        // Initializer entries are mapped row-major: [1][0] follows the first three entries.
        assert.strictEqual(
            getVariableStateAt(parseResults, "V.L.Values[1][0]", position).values[0].text,
            "4"
        );
        assert.strictEqual(
            getVariableStateAt(parseResults, "V.L.Values[1][2]", position).values[0].text,
            "42"
        );
        assert.strictEqual(
            getVariableStateAt(parseResults, "P20[1]", position).values[0].text,
            "4"
        );
    });

    test("keeps array initializer positions when one element is dynamic", () => {
        const text = [
            "#VAR",
            "V.L.Values[3] = [1, V.P.Runtime, 3]",
            "#ENDVAR"
        ].join("\n");
        const parseResults = getParseResults(text);
        const position = { line: 2, character: 30 };

        assert.strictEqual(
            getVariableStateAt(parseResults, "V.L.Values[0]", position).values[0].text,
            "1"
        );
        assert.strictEqual(
            getVariableStateAt(parseResults, "V.L.Values[1]", position).certainty,
            ArithmeticCertainty.unknown
        );
        assert.strictEqual(
            getVariableStateAt(parseResults, "V.L.Values[2]", position).values[0].text,
            "3"
        );
    });

    test("evaluates expressions inside array initializers", () => {
        const text = [
            "#VAR",
            "P1 = 2",
            "V.L.Base = 5",
            "V.L.Values[4] = [P1 + 1, SQRT[9], V.L.Base * 2, V.P.Runtime]",
            "#ENDVAR"
        ].join("\n");
        const parseResults = getParseResults(text);
        const position = { line: 4, character: 7 };

        assert.strictEqual(
            getVariableStateAt(parseResults, "V.L.Values[0]", position).values[0].text,
            "3"
        );
        assert.strictEqual(
            getVariableStateAt(parseResults, "V.L.Values[1]", position).values[0].text,
            "3"
        );
        assert.strictEqual(
            getVariableStateAt(parseResults, "V.L.Values[2]", position).values[0].text,
            "10"
        );
        assert.strictEqual(
            getVariableStateAt(parseResults, "V.L.Values[3]", position).certainty,
            ArithmeticCertainty.unknown
        );
    });

    test("uses declared type defaults for arrays without initializers", () => {
        const text = [
            "#VAR",
            "V.L.Numbers[2]",
            "V.L.Flags[2] : BOOLEAN",
            "V.L.Names[2] : STRING[20]",
            "V.L.Real64Values[2] : REAL64",
            "#ENDVAR"
        ].join("\n");
        const parseResults = getParseResults(text);
        const position = { line: 4, character: 7 };

        assert.strictEqual(
            getVariableStateAt(parseResults, "V.L.Numbers[1]", position).values[0].text,
            "0"
        );
        assert.strictEqual(
            getVariableStateAt(parseResults, "V.L.Flags[1]", position).values[0].text,
            "0"
        );
        assert.strictEqual(
            getVariableStateAt(parseResults, "V.L.Names[1]", position).values[0].text,
            "\"\""
        );
        assert.strictEqual(
            getVariableStateAt(parseResults, "V.L.Real64Values[1]", position).values[0].text,
            "0"
        );
        assert.deepStrictEqual(
            getDiagnostics(text).filter(item => item.code === "array-initializer-length"),
            []
        );
    });

    test("uses declared type defaults for scalar variables without initializers", () => {
        const text = [
            "#VAR",
            "V.L.Number",
            "V.L.Flag : BOOLEAN",
            "V.L.Name : STRING[20]",
            "V.L.Real64Value : REAL64",
            "P100",
            "#ENDVAR"
        ].join("\n");
        const parseResults = getParseResults(text);
        const position = { line: 6, character: 7 };

        assert.strictEqual(getVariableStateAt(parseResults, "V.L.Number", position).values[0].text, "0");
        assert.strictEqual(getVariableStateAt(parseResults, "V.L.Flag", position).values[0].text, "0");
        assert.strictEqual(getVariableStateAt(parseResults, "V.L.Name", position).values[0].text, "\"\"");
        assert.strictEqual(
            getVariableStateAt(parseResults, "V.L.Real64Value", position).values[0].text,
            "0"
        );
        assert.strictEqual(getVariableStateAt(parseResults, "P100", position).values[0].text, "0");
    });

    test("supports multiline array initializers", () => {
        const text = [
            "#VAR",
            "P1 = 2",
            "V.L.Values[2][3] = [P1 + 1, 2, SQRT[9], \\",
            "                    4, 2 + 3, 6]",
            "#ENDVAR"
        ].join("\n");
        const parseResults = getParseResults(text);
        const position = { line: 4, character: 7 };

        assert.strictEqual(
            getVariableStateAt(parseResults, "V.L.Values[0][0]", position).values[0].text,
            "3"
        );
        assert.strictEqual(
            getVariableStateAt(parseResults, "V.L.Values[1][1]", position).values[0].text,
            "5"
        );
        assert.deepStrictEqual(
            getDiagnostics(text).filter(item => item.code === "array-initializer-length"),
            []
        );
    });

    test("reports array initializer length mismatches", () => {
        const text = [
            "#VAR",
            "V.L.TooShort[3] = [1, 2]",
            "V.L.TooLong[2] = [1, 2, 3]",
            "#ENDVAR"
        ].join("\n");

        const diagnostics = getDiagnostics(text)
            .filter(item => item.code === "array-initializer-length");

        assert.strictEqual(diagnostics.length, 2);
        assert.ok(diagnostics.some(item => String(item.message).includes("expects 3")));
        assert.ok(diagnostics.some(item => String(item.message).includes("expects 2")));
    });

    test("evaluates SIZEOF for declared arrays", () => {
        const text = [
            "#VAR",
            "V.L.Matrix[2][3] = [1, 2, 3, 4, 5, 6]",
            "V.L.Value = 5",
            "P99[3][4] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]",
            "#ENDVAR",
            "P1 = SIZEOF[V.L.Matrix]",
            "P2 = SIZEOF[V.L.Matrix, 2]",
            "P3 = SIZEOF[V.L.Matrix, 3]",
            "P4 = SIZEOF[V.L.Value]",
            "P5 = SIZEOF[P99, 2]",
            "L CYCLE [NAME=SysCalibBacklash1.ecy @P2=P1 + P2]",
            "L CYCLE [NAME=SysCalibBacklash1.ecy @P2=SIZEOF[V.L.Matrix, 3]]"
        ].join("\n");
        const parseResults = getParseResults(text);
        const position = { line: 11, character: 20 };

        assert.strictEqual(getVariableStateAt(parseResults, "P1", position).values[0].text, "2");
        assert.strictEqual(getVariableStateAt(parseResults, "P2", position).values[0].text, "3");
        assert.strictEqual(getVariableStateAt(parseResults, "P3", position).values[0].text, "-1");
        assert.strictEqual(getVariableStateAt(parseResults, "P4", position).values[0].text, "-1");
        assert.strictEqual(getVariableStateAt(parseResults, "P5", position).values[0].text, "4");
        const diagnostics = getDiagnostics(text);
        assert.strictEqual(diagnostics.length, 1);
        assert.strictEqual(diagnostics[0].code, "cycle-parameter-value");
    });

    test("evaluates EXIST for local scalars and arrays", () => {
        const text = [
            "#VAR",
            "V.L.Value = 5",
            "V.L.Values[2] = [10, 20]",
            "#ENDVAR",
            "P1 = EXIST[V.L.Value]",
            "P2 = EXIST[V.L.Missing]",
            "P3 = EXIST[V.L.Values[1]]",
            "P4 = EXIST[V.L.Values[2]]",
            "P5 = EXIST[P99]",
            "P6 = EXIST[V.E.RuntimeValue]"
        ].join("\n");
        const parseResults = getParseResults(text);
        const position = { line: 9, character: 30 };

        assert.strictEqual(getVariableStateAt(parseResults, "P1", position).values[0].text, "1");
        assert.strictEqual(getVariableStateAt(parseResults, "P2", position).values[0].text, "0");
        assert.strictEqual(getVariableStateAt(parseResults, "P3", position).values[0].text, "1");
        assert.strictEqual(getVariableStateAt(parseResults, "P4", position).values[0].text, "0");
        assert.strictEqual(getVariableStateAt(parseResults, "P5", position).values[0].text, "0");
        assert.strictEqual(
            getVariableStateAt(parseResults, "P6", position).certainty,
            ArithmeticCertainty.unknown
        );
    });

    test("evaluates EXIST inside cycle parameters", () => {
        const text = [
            "#VAR",
            "V.L.Value = 5",
            "#ENDVAR",
            "L CYCLE [NAME=SysCalibBacklash1.ecy @P2=EXIST[V.L.Value]]",
            "L CYCLE [NAME=SysCalibBacklash1.ecy @P2=EXIST[V.L.Missing]]"
        ].join("\n");
        const diagnostics = getDiagnostics(text);

        assert.strictEqual(diagnostics.length, 1);
        assert.strictEqual(diagnostics[0].code, "cycle-parameter-value");
    });

    test("evaluates array elements in cycle diagnostics", () => {
        const text = [
            "#VAR",
            "V.L.Values[2] = [0, -1]",
            "#ENDVAR",
            "L CYCLE [NAME=SysCalibBacklash1.ecy @P2=V.L.Values[1]]"
        ].join("\n");

        const diagnostics = getDiagnostics(text);
        assert.strictEqual(diagnostics.length, 1);
        assert.strictEqual(diagnostics[0].code, "cycle-parameter-value");
    });

    test("uses evaluated initializer expressions in cycle diagnostics", () => {
        const text = [
            "#VAR",
            "P1 = 2",
            "V.L.Values[1] = [P1 - 3]",
            "#ENDVAR",
            "L CYCLE [NAME=SysCalibBacklash1.ecy @P2=V.L.Values[0]]"
        ].join("\n");

        const diagnostics = getDiagnostics(text);
        assert.strictEqual(diagnostics.length, 1);
        assert.strictEqual(diagnostics[0].code, "cycle-parameter-value");
    });

    test("reports statically invalid array accesses", () => {
        const text = [
            "#VAR",
            "V.L.Values[2][3] = [1, 2, 3, 4, 5, 6]",
            "P1 = 0",
            "#ENDVAR",
            "P2 = V.L.Values[2][0]",
            "P3 = V.L.Values[1]",
            "P4 = V.L.Values[1][1.5]",
            "V.L.Values[0][3] = 9"
        ].join("\n");

        const diagnostics = getDiagnostics(text)
            .filter(item => item.code === "arithmetic-expression-domain");

        // All three failures are provable from the local declaration. Each remains attached to the
        // expression so subsequent lines continue to be parsed and diagnosed independently.
        assert.strictEqual(diagnostics.length, 4);
        assert.ok(diagnostics.some(item => String(item.message).includes("0..1")));
        assert.ok(diagnostics.some(item => String(item.message).includes("expects 2")));
        assert.ok(diagnostics.some(item => String(item.message).includes("non-negative integer")));
    });

    test("reports arrays with more than four dimensions but leaves dynamic indices unknown", () => {
        const text = [
            "#VAR",
            "V.L.TooMany[1][1][1][1][1] = [1]",
            "#ENDVAR",
            "P1 = V.L.TooMany[V.P.Runtime][0][0][0][0]"
        ].join("\n");

        const diagnostics = getDiagnostics(text);
        assert.ok(diagnostics.some(item => item.code === "array-dimension-limit"));
        assert.ok(!diagnostics.some(item => item.code === "arithmetic-expression-domain"));
    });

    test("rejects invalid custom cycle metadata without replacing active metadata", () => {
        const bundledDiagnostic = getDiagnostics("L CYCLE [NAME=SysCalibBacklash1 @P2=0]");
        const invalidCycles = JSON.parse(`[
            {
                "Name": "BrokenCycle",
                "ParameterList": [{
                    "Name": "P1",
                    "RequirementDictionary": {}
                }]
            }
        ]`);
        const metadataPath = path.join(process.cwd(), "cycleDiagnostics-invalid.json");
        try {
            fs.writeFileSync(metadataPath, JSON.stringify(invalidCycles), "utf8");
            assert.throws(() => configureCycleDiagnostics(metadataPath, null), /Type is missing/);
        } finally {
            fs.rmSync(metadataPath, { force: true });
        }
        assert.deepStrictEqual(
            getDiagnostics("L CYCLE [NAME=SysCalibBacklash1 @P2=0]"),
            bundledDiagnostic
        );
    });

    test("reloads changed cycle metadata through its file watcher", async () => {
        const metadataPath = path.join(process.cwd(), "cycleDiagnostics-watch.json");
        const firstMetadata = createTestCycle("WatchedCycle", 6);
        const secondMetadata = createTestCycle("WatchedCycle", 4);
        let reloadCount = 0;
        try {
            fs.writeFileSync(metadataPath, JSON.stringify(firstMetadata), "utf8");
            configureCycleDiagnostics(metadataPath, null, () => reloadCount++);
            assert.strictEqual(getWatchedCycleDiagnosticsPath(), metadataPath);
            assert.deepStrictEqual(getDiagnostics("L CYCLE [NAME=WatchedCycle @P7=5]"), []);

            fs.writeFileSync(metadataPath, JSON.stringify(secondMetadata), "utf8");
            await waitForCondition(() => reloadCount > 0);

            assert.ok(getDiagnostics("L CYCLE [NAME=WatchedCycle @P7=5]")
                .some(item => item.code === "cycle-parameter-value"));
        } finally {
            configureCycleDiagnostics("", null);
            fs.rmSync(metadataPath, { force: true });
        }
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

    test("links unknown parameters to the cycle parameter documentation", () => {
        updateSettings({
            "isg-cnc": {
                documentationPath: "https://www.isg-stuttgart.de/fileadmin/kernel/kernel-html/",
                extensionForCycles: ".ecy",
                locale: "en-GB",
                cycleSnippetFormatting: "multi-line"
            },
            files: { associations: {} }
        });
        const diagnostic = getDiagnostics(
            "L CYCLE [NAME=SysCalcCircle @P70=1]"
        ).find(item => item.code === "cycle-unknown-parameter");

        assert.ok(diagnostic?.codeDescription);
        assert.strictEqual(
            diagnostic.codeDescription.href,
            "https://www.isg-stuttgart.de/fileadmin/kernel/kernel-html/en-GB/887947147.html"
        );
    });

    test("links invalid values and arithmetic errors to their documentation", () => {
        updateSettings({
            "isg-cnc": {
                documentationPath: "https://www.isg-stuttgart.de/fileadmin/kernel/kernel-html/",
                extensionForCycles: ".ecy",
                locale: "de-DE",
                cycleSnippetFormatting: "multi-line"
            },
            files: { associations: {} }
        });
        const valueDiagnostic = getDiagnostics(
            "L CYCLE [NAME=SysCalibLaserAligning @P13=0]"
        ).find(item => item.code === "cycle-parameter-value");
        const arithmeticDiagnostic = getDiagnostics(
            "L CYCLE [NAME=SysCalibBacklash1 @P2=SQRT[0]]"
        ).find(item => item.code === "cycle-parameter-value");
        const standaloneArithmetic = getDiagnostics("P1=SQRT[0]")
            .find(item => item.code === "arithmetic-expression-domain");

        assert.ok(valueDiagnostic?.codeDescription?.href.endsWith("/de-DE/1207849995.html"));
        assert.ok(arithmeticDiagnostic?.codeDescription?.href.endsWith("/de-DE/206014219.html"));
        assert.ok(standaloneArithmetic?.codeDescription?.href.endsWith("/de-DE/206014219.html"));
        updateSettings({
            "isg-cnc": {
                documentationPath: "",
                extensionForCycles: ".ecy",
                locale: "en-GB",
                cycleSnippetFormatting: "multi-line"
            },
            files: { associations: {} }
        });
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

    test("diagnoses every unresolved range placeholder without losing assignments", () => {
        const cycleName = "SysCalcCircle";
        const text = `L CYCLE [NAME=${cycleName}.cyc `
            + Array.from({ length: 20 }, (_, index) => `@P${50 + index}=[-Infinity,Infinity]`).join(" ")
            + "]";
        const diagnostics = getDiagnostics(text);

        assert.strictEqual(
            diagnostics.filter(item => item.code === "cycle-parameter-value").length,
            20
        );
        assert.ok(!diagnostics.some(item => item.code === "cycle-missing-required-parameter"));
    });

    test("uses declarations and sequential assignments as cycle parameter values", () => {
        const text = [
            "#VAR",
            "V.L.Diameter = 5",
            "#ENDVAR",
            "V.L.Diameter = 0",
            "L CYCLE [NAME=SysCalibBacklash1 @P2=V.L.Diameter]"
        ].join("\n");
        const diagnostic = getDiagnostics(text).find(item => item.code === "cycle-parameter-value");

        assert.ok(diagnostic);
        assert.strictEqual(diagnostic.severity, DiagnosticSeverity.Error);
        assert.strictEqual(diagnostic.message, "The value 0 is not allowed for @P2.");
    });

    test("uses warnings when control flow makes a variable value uncertain", () => {
        const text = [
            "#VAR",
            "V.L.Diameter = 5",
            "#ENDVAR",
            "$IF TRUE",
            "V.L.Diameter = 0",
            "$ENDIF",
            "L CYCLE [NAME=SysCalibBacklash1 @P2=V.L.Diameter]"
        ].join("\n");
        const diagnostic = getDiagnostics(text).find(item => item.code === "cycle-parameter-value");

        assert.ok(diagnostic);
        assert.strictEqual(diagnostic.severity, DiagnosticSeverity.Warning);
        assert.ok((diagnostic.message as string).includes("control flow"));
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

    test("diagnostics mode changes which closed workspace files are analyzed", async function () {
        // Exercise the LSP/VS Code boundary rather than only testing configuration parsing.
        this.timeout(15000);
        const configuration = vscode.workspace.getConfiguration("isg-cnc");
        const workspacePath = vscode.workspace.workspaceFolders![0].uri.fsPath;
        const selectedRoot = path.join(workspacePath, "diagnostics-selected");
        const excludedRoot = path.join(workspacePath, "diagnostics-excluded");
        const selectedPath = path.join(selectedRoot, "invalid.nc");
        const excludedPath = path.join(excludedRoot, "invalid.nc");
        const selectedUri = vscode.Uri.file(selectedPath);
        const excludedUri = vscode.Uri.file(excludedPath);
        const invalidCycle = "L CYCLE [NAME=SysCalibBacklash1 @P2=-1]";

        // Both files contain the same error; only their location distinguishes the expected result.
        fs.mkdirSync(selectedRoot, { recursive: true });
        fs.mkdirSync(excludedRoot, { recursive: true });
        fs.writeFileSync(selectedPath, invalidCycle, "utf8");
        fs.writeFileSync(excludedPath, invalidCycle, "utf8");

        try {
            await vscode.commands.executeCommand("workbench.action.closeAllEditors");
            await configuration.update(
                "diagnosticsDirectories",
                ["diagnostics-selected"],
                vscode.ConfigurationTarget.Workspace
            );
            await configuration.update(
                "diagnosticsMode",
                "selectedDirectories",
                vscode.ConfigurationTarget.Workspace
            );

            // selectedDirectories includes only the configured closed-file subtree.
            assert.ok((await waitForDiagnostics(selectedUri)).some(item => item.source === "isg-cnc"));
            assert.deepStrictEqual(await waitForNoDiagnostics(excludedUri), []);

            await configuration.update(
                "diagnosticsMode",
                "workspace",
                vscode.ConfigurationTarget.Workspace
            );
            // workspace expands the scope without opening the second file.
            assert.ok((await waitForDiagnostics(excludedUri)).some(item => item.source === "isg-cnc"));

            await configuration.update(
                "diagnosticsMode",
                "openFiles",
                vscode.ConfigurationTarget.Workspace
            );
            // Switching back must actively clear diagnostics that came from the workspace scan.
            assert.deepStrictEqual(await waitForNoDiagnostics(selectedUri), []);
            assert.deepStrictEqual(await waitForNoDiagnostics(excludedUri), []);
        } finally {
            await configuration.update(
                "diagnosticsMode",
                undefined,
                vscode.ConfigurationTarget.Workspace
            );
            await configuration.update(
                "diagnosticsDirectories",
                undefined,
                vscode.ConfigurationTarget.Workspace
            );
            fs.rmSync(selectedRoot, { recursive: true, force: true });
            fs.rmSync(excludedRoot, { recursive: true, force: true });
        }
    });

    test("publishes diagnostics from cycles.json configured by VS Code path", async () => {
        const customCycles = JSON.parse(`[
            {
                "Name": "ConfiguredCycle",
                "DescriptionDictionary": {
                    "en-US": "Configured cycle",
                    "de-DE": "Konfigurierter Zyklus"
                },
                "License": "None",
                "SubCycles": [],
                "Version": "1",
                "ParameterList": [{
                    "Name": "P1",
                    "DescriptionDictionary": {
                        "en-US": "Configured parameter",
                        "de-DE": "Konfigurierter Parameter"
                    },
                    "DependencyList": [],
                    "RequirementDictionary": {
                        "Min": "1",
                        "Max": "2",
                        "Required": "true",
                        "NotZero": "false",
                        "Type": "integer",
                        "ValueRestriction": []
                    }
                }]
            }
        ]`);
        const configuration = vscode.workspace.getConfiguration("isg-cnc");
        const workspacePath = vscode.workspace.workspaceFolders![0].uri.fsPath;
        const fileName = "cycleDiagnostics-custom.json";
        const metadataPath = path.join(workspacePath, fileName);
        try {
            fs.writeFileSync(metadataPath, JSON.stringify(customCycles), "utf8");
            await configuration.update(
                "cycleDiagnosticsPath",
                fileName,
                vscode.ConfigurationTarget.Workspace
            );
            const document = await vscode.workspace.openTextDocument({
                language: "isg-cnc",
                content: "L CYCLE [NAME=ConfiguredCycle.ecy @P1=3]"
            });
            await vscode.window.showTextDocument(document);

            const diagnostics = await waitForDiagnostics(document.uri);
            assert.ok(diagnostics.some(item =>
                item.source === "isg-cnc"
                && item.range.start.character === document.getText().indexOf("3")
            ));
        } finally {
            await configuration.update(
                "cycleDiagnosticsPath",
                undefined,
                vscode.ConfigurationTarget.Workspace
            );
            await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
            fs.rmSync(metadataPath, { force: true });
        }
    });
});

function getDiagnostics(text: string) {
    return getCycleDiagnostics(TextDocument.create("file:///test.nc", "isg-cnc", 1, text));
}

function createTestCycle(name: string, maximum: number): unknown[] {
    return JSON.parse(`[
        {
            "Name": "${name}",
            "DescriptionDictionary": {
                "en-US": "Test cycle",
                "de-DE": "Testzyklus"
            },
            "License": "None",
            "SubCycles": [],
            "Version": "1",
            "ParameterList": [{
                "Name": "P7",
                "DescriptionDictionary": {
                    "en-US": "Test parameter",
                    "de-DE": "Testparameter"
                },
                "DependencyList": [],
                "RequirementDictionary": {
                    "Min": "1",
                    "Max": "${maximum}",
                    "Required": "true",
                    "NotZero": "false",
                    "Type": "integer",
                    "ValueRestriction": []
                }
            }]
        }
    ]`);
}

async function waitForCondition(condition: () => boolean): Promise<void> {
    const timeout = Date.now() + 3000;
    while (!condition()) {
        if (Date.now() > timeout) {
            throw new Error("Timed out waiting for file watcher callback.");
        }
        await new Promise(resolve => setTimeout(resolve, 25));
    }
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

async function waitForNoDiagnostics(uri: vscode.Uri): Promise<readonly vscode.Diagnostic[]> {
    const timeout = Date.now() + 5000;
    while (Date.now() < timeout) {
        const diagnostics = vscode.languages.getDiagnostics(uri);
        if (diagnostics.length === 0) {
            return diagnostics;
        }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    return vscode.languages.getDiagnostics(uri);
}
