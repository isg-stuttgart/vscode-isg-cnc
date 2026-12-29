import * as assert from 'assert';
import * as vscode from "vscode";
import { getPathOfWorkspaceFile } from '../testHelper';
import { getHoverInformation } from '../../../../server/src/hover';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type { Hover, MarkupContent } from 'vscode-languageserver-types';
const commands = vscode.commands;
// open test file
const testFilePath = getPathOfWorkspaceFile("isgCycles_test.nc");
const testFileUri = vscode.Uri.file(testFilePath);
const docHover1Path = getPathOfWorkspaceFile("docHover1.nc");
const docHover1Uri = vscode.Uri.file(docHover1Path);
const docHover2Path = getPathOfWorkspaceFile("docHover2.nc");
const docHover2Uri = vscode.Uri.file(docHover2Path);
// update language to english
vscode.workspace.getConfiguration("isg-cnc").update("locale", "en-GB");
suite('LS Cycle Hover Information', () => {
    test('Hover Information for cycle call name', async () => {
        const doc = await vscode.workspace.openTextDocument(testFileUri);
        const hover = getHoverInformation({ line: 1, character: 17 }, TextDocument.create(testFileUri.toString(), "isg-cnc", 0, doc.getText()), null, new Map<string, TextDocument>());
        assert.ok(hover !== undefined && hover !== null);
        assert.ok((getHoverContent(hover) as any).value.includes("SysCalibToolSettingProbe"));
    });

    test('Hover Information for cycle parameter (both single-line and multi-line)', async () => {
        const hoverMulti = getHoverInformation({ line: 2, character: 4 }, TextDocument.create(testFileUri.toString(), "isg-cnc", 0, (await vscode.workspace.openTextDocument(testFileUri)).getText()), null, new Map<string, TextDocument>());
        const hoverSingle = getHoverInformation({ line: 8, character: 45 }, TextDocument.create(testFileUri.toString(), "isg-cnc", 0, (await vscode.workspace.openTextDocument(testFileUri)).getText()), null, new Map<string, TextDocument>());
        assert.ok(hoverMulti !== undefined && hoverMulti !== null);
        assert.ok(hoverSingle !== undefined && hoverSingle !== null);
        assert.ok(getHoverContent(hoverMulti).includes("P6"));
        assert.ok(getHoverContent(hoverSingle).includes("P6"));
    });

    test('Cycle parameter hover includes evaluated assigned value', () => {
        const text = [
            "#VAR",
            "V.L.VALUE = 0",
            "#ENDVAR",
            "L CYCLE [NAME=SysCalibBacklash1.ecy @P2=V.L.VALUE+25]"
        ].join("\n");
        const document = TextDocument.create("file:///cycle-value-hover.nc", "isg-cnc", 0, text);
        const hover = getHoverInformation(
            { line: 3, character: 39 },
            document,
            null,
            new Map([["file:///cycle-value-hover.nc", document]])
        );

        assert.ok(JSON.stringify(hover?.contents).includes("Assigned value"));
        assert.ok(JSON.stringify(hover?.contents).includes("25"));
    });

    test('Cycle parameter hover retains complete unknown indexed expressions', () => {
        const text = "L CYCLE [NAME=SysCalibBacklash1.ecy @P2=Array[1]]";
        const document = TextDocument.create("file:///cycle-array-hover.nc", "isg-cnc", 0, text);
        const hover = getHoverInformation(
            { line: 0, character: 39 },
            document,
            null,
            new Map([["file:///cycle-array-hover.nc", document]])
        );

        const content = JSON.stringify(hover?.contents);
        assert.ok(content.includes("Assigned expression"));
        assert.ok(content.includes("Array[1]"));
        assert.ok(!content.includes("Array[1`\""));
    });

    test('Variable and P-parameter values hover inside cycle calls', () => {
        const text = [
            "#VAR",
            "V.L.VALUE = 25",
            "#ENDVAR",
            "P10 = 30",
            "L CYCLE [NAME=SysCalibBacklash1.ecy @P2=V.L.VALUE]",
            "L CYCLE [NAME=SysCalibBacklash1.ecy @P2=P10]"
        ].join("\n");

        const variableDocument = TextDocument.create("file:///cycle-symbol-hover.nc", "isg-cnc", 0, text);
        const variableHover = getHoverInformation(
            { line: 4, character: 47 },
            variableDocument,
            null,
            new Map([[variableDocument.uri, variableDocument]])
        );
        const pHover = getHoverInformation(
            { line: 5, character: 43 },
            variableDocument,
            null,
            new Map([[variableDocument.uri, variableDocument]])
        );

        assert.ok(JSON.stringify(variableHover?.contents).includes("25"));
        assert.ok(JSON.stringify(pHover?.contents).includes("30"));
    });

    test('Array base-name hover lists evaluated elements', () => {
        const text = [
            "#VAR",
            "V.L.Matrix[2][2] = [1, 1 + 1, SQRT[9], V.P.Runtime]",
            "#ENDVAR",
            "XV.L.Matrix"
        ].join("\n");
        const document = TextDocument.create("file:///array-hover.nc", "isg-cnc", 0, text);
        const hover = getHoverInformation(
            { line: 3, character: 5 },
            document,
            null,
            new Map([[document.uri, document]])
        );
        const content = JSON.stringify(hover?.contents);

        assert.ok(content.includes("Array values (2 × 2)"));
        assert.ok(content.includes("[0][0]"));
        assert.ok(content.includes("[0][1]"));
        assert.ok(content.includes("1"));
        assert.ok(content.includes("2"));
        assert.ok(content.includes("3"));
        assert.ok(content.includes("determined at runtime"));
    });
});

suite('LS Doc Comment Hover Content', () => {
    test('Hover Content for local suprogram/cycle', async () => {
        await vscode.workspace.openTextDocument(docHover1Uri);
        const nameHover = await executeHover(docHover1Uri, new vscode.Position(8, 5));
        const prgCallHover = await executeHover(docHover1Uri, new vscode.Position(14, 5));
        const cycleCallHover = await executeHover(docHover1Uri, new vscode.Position(15, 16));
        const declarationHoverShouldNotContainName = await executeHover(docHover1Uri, new vscode.Position(8, 1));
        const callHoverShouldNotContainName = await executeHover(docHover1Uri, new vscode.Position(14, 1));
        const cycleHoverShouldNotContainName = await executeHover(docHover1Uri, new vscode.Position(15, 4));

        checkHoverContentCorrect(nameHover, "**UP1** (Local Subprogram)");
        checkHoverContentCorrect(prgCallHover, "**UP1** (Local Subprogram Call)");
        checkHoverContentCorrect(cycleCallHover, "**UP1** (Local Cycle Call)");
        assert.ok(declarationHoverShouldNotContainName?.includes("UP1") === false);
        assert.ok(!callHoverShouldNotContainName?.includes("UP1"));
        assert.ok(!cycleHoverShouldNotContainName?.includes("UP1"));

        function checkHoverContentCorrect(hover: string | null, specialIncludes: string) {
            assert.ok(hover !== null);
            const expectedIncludes = [
                "Some description",
                "*@param* ```parameterOne```  — Description of parameterOne",
                "*@throws* ```ErrorName```  — Description of ErrorName"
            ];
            expectedIncludes.push(specialIncludes);
            expectedIncludes.forEach(expected => {
                assert.ok(hover.includes(expected));
            });
        }
    });

    test('Hover Content for global suprogram/cycle', async () => {
        // open file with main program to be called
        await vscode.workspace.openTextDocument(docHover1Uri);
        const nameHover = await executeHover(docHover1Uri, new vscode.Position(13, 5));
        assert.ok(nameHover?.includes("**MAINPROGRAM** (Main Program)"));
        assert.ok(nameHover?.includes("Doc for Main Program"));

        // open file with global calls
        await vscode.workspace.openTextDocument(docHover2Uri);
        const prgCallHover = await executeHover(docHover2Uri, new vscode.Position(0, 5));
        assert.ok(prgCallHover?.includes("**docHover1.nc** (Global Subprogram Call)"));
        assert.ok(prgCallHover?.includes("Doc for Main Program"));
        assert.ok(prgCallHover?.includes("File Location:"));

        const cycleCallHover = await executeHover(docHover2Uri, new vscode.Position(1, 16));
        assert.ok(cycleCallHover?.includes("**docHover1.nc** (Global Cycle Call)"));
        assert.ok(cycleCallHover?.includes("Doc for Main Program"));
        assert.ok(cycleCallHover?.includes("File Location:"));
    });

    test("Hover Content for Goto Blocknumber/Label", async () => {
        await vscode.workspace.openTextDocument(docHover1Uri);
        // blocknumber label
        const blockNumHover = await executeHover(docHover1Uri, new vscode.Position(21, 2));
        assert.ok(blockNumHover?.includes("**N10** (Blocknumber Label)"));
        assert.ok(blockNumHover?.includes("Doc for N10"));

        // goto blocknumber label
        const gotoBlocknumHover = await executeHover(docHover1Uri, new vscode.Position(22, 8));
        assert.ok(gotoBlocknumHover?.includes("**N10** (GOTO Blocknumber)"));
        assert.ok(gotoBlocknumHover?.includes("Doc for N10"));

        // label
        const labelHover = await executeHover(docHover1Uri, new vscode.Position(26, 5));
        assert.ok(labelHover?.includes("**testlabel** (Label)"));
        assert.ok(labelHover?.includes("Doc for testLabel"));

        // goto label
        const gotoLabelHover = await executeHover(docHover1Uri, new vscode.Position(27, 9));
        assert.ok(gotoLabelHover?.includes("**testlabel** (GOTO Label)"));
        assert.ok(gotoLabelHover?.includes("Doc for testLabel"));
    });

    test("Variable hover prioritizes block comments with LF and CRLF", async () => {
        const source = (await vscode.workspace.openTextDocument(docHover1Uri)).getText();
        // Verify the same hover behavior with both Unix (LF) and Windows (CRLF) line endings.
        for (const lineEnding of ["\n", "\r\n"]) {
            const text = source.replace(/\r\n|\r|\n/g, lineEnding);
            const document = TextDocument.create(docHover1Uri.toString(), "isg-cnc", 0, text);
            const hover = getHoverInformation({ line: 35, character: 5 }, document, null, new Map<string, TextDocument>());
            assert.ok(JSON.stringify(hover?.contents).includes("First Prio Doc for V.P.VAR_1"));
        }
    });

    test("Variable hover includes tracked sequential value", () => {
        const text = [
            "#VAR",
            "V.L.TRACKED = 5",
            "#ENDVAR",
            "V.L.TRACKED = 8",
            "XV.L.TRACKED"
        ].join("\n");
        const document = TextDocument.create("file:///tracked.nc", "isg-cnc", 0, text);
        const hover = getHoverInformation(
            { line: 4, character: 4 },
            document,
            null,
            new Map([["file:///tracked.nc", document]])
        );

        assert.ok(JSON.stringify(hover?.contents).includes("Current value"));
        assert.ok(JSON.stringify(hover?.contents).includes("8"));
    });

    test("Variable hover includes a tracked expression value", () => {
        const text = [
            "#VAR",
            "V.L.AXIS : UNS32 = 1",
            "V.L.TRACKED : REAL = 0",
            "#ENDVAR",
            "V.L.TRACKED = V.L.AXIS + 24",
            "XV.L.TRACKED"
        ].join("\n");
        const document = TextDocument.create("file:///tracked-expression.nc", "isg-cnc", 0, text);
        const hover = getHoverInformation(
            { line: 5, character: 4 },
            document,
            null,
            new Map([["file:///tracked-expression.nc", document]])
        );

        assert.ok(JSON.stringify(hover?.contents).includes("Current value"));
        assert.ok(JSON.stringify(hover?.contents).includes("25"));
    });

    test("Assignment target and right-hand variables use distinct values", () => {
        const text = [
            "#VAR",
            "V.L.Diameter = 20",
            "#ENDVAR",
            "V.L.Diameter = V.L.Diameter + V.L.Diameter"
        ].join("\n");
        const document = TextDocument.create("file:///assignment-hover.nc", "isg-cnc", 0, text);
        const openDocs = new Map([[document.uri, document]]);

        const targetHover = getHoverInformation(
            { line: 3, character: 4 },
            document,
            null,
            openDocs
        );
        const leftHover = getHoverInformation(
            { line: 3, character: 18 },
            document,
            null,
            openDocs
        );
        const rightHover = getHoverInformation(
            { line: 3, character: 32 },
            document,
            null,
            openDocs
        );

        assert.ok(JSON.stringify(targetHover?.contents).includes("40"));
        assert.ok(JSON.stringify(leftHover?.contents).includes("20"));
        assert.ok(JSON.stringify(rightHover?.contents).includes("20"));
    });

    test("P-parameter hover includes tracked expression value", () => {
        const text = [
            "P10 = 20",
            "P11 = P10 * 2",
            "XP11"
        ].join("\n");
        const document = TextDocument.create("file:///tracked-p-parameter.nc", "isg-cnc", 0, text);
        const hover = getHoverInformation(
            { line: 2, character: 2 },
            document,
            null,
            new Map([["file:///tracked-p-parameter.nc", document]])
        );

        assert.ok(JSON.stringify(hover?.contents).includes("(P-Parameter)"));
        assert.ok(JSON.stringify(hover?.contents).includes("40"));
    });

    test("Hover Content for Variable", async () => {
        await vscode.workspace.openTextDocument(docHover1Uri);

        const varDecHover1 = await executeHover(docHover1Uri, new vscode.Position(35, 5));
        assert.ok(varDecHover1?.includes("**V.P.VAR_1** (Variable Declaration)"));
        assert.ok(varDecHover1?.includes("First Prio Doc for V.P.VAR_1"));

        const varDecHover2 = await executeHover(docHover1Uri, new vscode.Position(36, 5));
        assert.ok(varDecHover2?.includes("**V.P.VAR_2** (Variable Declaration)"));
        assert.ok(varDecHover2?.includes("Doc for V.P.VAR_2"));

        const varUseHover = await executeHover(docHover1Uri, new vscode.Position(39, 5));
        assert.ok(varUseHover?.includes("**V.P.VAR_1** (Variable)"));
        assert.ok(varUseHover?.includes("First Prio Doc for V.P.VAR_1"));
    });
});
async function executeHover(uri: vscode.Uri, position: vscode.Position): Promise<string | null> {
    const hoverArr = await commands.executeCommand("vscode.executeHoverProvider", uri, position) as Hover[];
    if (hoverArr.length === 0) {
        return null;
    }
    const hover = hoverArr[0];
    const hoverContents = hover.contents as unknown as MarkupContent[];
    const string = hoverContents[0].value;
    return string;
}

function getHoverContent(hover: Hover) {
    return (hover.contents as string);
}