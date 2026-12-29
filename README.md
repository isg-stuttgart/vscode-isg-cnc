# ISG CNC (vscode-isg-cnc README)

This extension for [Visual Studio Code](https://code.visualstudio.com/) should help you write nc code for the ISG CNC kernel.
We support syntax highlighting, snippets and many more features. The features can be used by pressing F1 in VS-Code and choose the `ISG-CNC:`-command you want to use or select the command in the `ISG commands` list of the right-click menu. \
The extension provide a sidebar which contains all cycle and tool calls in the actual file. \
The keyboard bindings can be changed at the keyboard preferences.\
For keyboard preferences press `CTRL+SHIFT+P` and type keyboard. Select Preferences: Open Keyboard Shortcuts.
Now you can search for isg-cnc to find or change shortcuts.\
After pressing `CTRL+SHIFT+P` you can also type ISG-CNC to find all exported commands for this extension. \
There is also an ISG-Command-Submenue when right-clicking, where you can trigger commands via mouse click. \
You can choose special color themes ISG-CNC Light and Dark by pressing F1 and type theme, select Preferences: Color Theme.
The documentation for ISG-CNC start with or without selection.

You can find and download the extension in the following marketplaces:

- [Microsoft Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=isg-cnc.vscode-isg-cnc)
- [Eclipse Foundation Open VSX Registry](https://open-vsx.org/extension/isg-cnc/vscode-isg-cnc)

## Contents

- [Requirements](#requirements)
- [Manuals](#manuals)
- [Features](#feature-listing)
- [Feature details](#feature-details)
  - [Showing diagnostics in the Problems view](#showing-diagnostics-in-the-problems-view)
  - [Diagnostics scope and performance](#diagnostics-scope-and-performance)
  - [Custom cycle diagnostics metadata](#custom-cycle-diagnostics-metadata)
  - [Subprogram comments](#sub-program-comments)
- [License and support](#license)
- [Development and testing](#testing-of-the-extension)

## Requirements

Visual Studio Code V1.73.1 or higher

## Manuals

- For more project details look at the project [pages](https://isg-stuttgart.github.io/vscode-isg-cnc/).
- More information about the nc code syntax look at the [ISG documentation](https://www.isg-stuttgart.de/fileadmin/kernel/kernel-html).
  - Direct link to the [german programming manual](https://www.isg-stuttgart.de/kernel-html5/de-DE/index.html#414992651)
  - Direct link to the [english programming manual](https://www.isg-stuttgart.de/kernel-html5/en-GB/index.html#414992651)

## Feature Listing
  ### Editing
  - Snippets and Hover information for ISG Cycle Calls and their parameters
  - Diagnostics for unknown or missing cycle parameters, missing values, type errors, values outside their documented ranges, and invalid V-/P-array dimensions or accesses
  - Locally trackable variable values are resolved for cycle diagnostics and displayed in hover information
  - Code completion
  - Code formatting
  - Add and remove blocknumbers
  - Align equal signs in selected range via command
  - Align line comments in selected range via command
  - Region folding (snippets triggered when typing "#region")

  ### Getting information
  - "Go to Definition" for program calls, goto-statements and self-defined variables (last one only rudimentary), use it via "strg+hover+leftclick" or "F12"
  - "Go to References" for program calls, goto-statements and self-defined variables (last one only rudimentary), use it via "shift+F12"
  - .isg-cnc-ignore file to ignore files/directories while searching for references/definitions. Create it by your own or use the "Add to -isg-cnc-ignore"-command on a file/directory. It follows the rules of the .gitignore specification. See https://git-scm.com/docs/gitignore for more information.
  - Syntax highlighting
  - Light and dark color theme for ISG CNC language
  - Find technology like T, F, S commands
  - Show and jump to fileoffset
  - Open documentation in browser
  - Sidebar to show important code fragments (currently: Tool calls and Program calls) of the currently opened NC-file. When clicked, cursor will land at the right file position.
  - Command to jump into a file by selecting it's name or absolute path and an optional offset 
  - Hover information for self-defined calls of subprograms/cycles based on [program-doc-comments](#sub-program-comments)

  ### Additionals
  - Command to change the language mode of a file or whole directory (accessible via right-click menu, not in the ISG Command Submenu)
  - Encrypt files by key

    > **Note:** The file encryption uses the Blowfish algorithm to stay compatible with the encrypted
    > file format expected by the ISG-CNC kernel (e.g. `.ecy` files). It is meant for format
    > compatibility, not as a strong, general-purpose security feature.

## Feature Details

### Showing diagnostics in the Problems view

ISG CNC errors and warnings are displayed in VS Code's **Problems** view in
the bottom panel.

To show the view:

- select **View > Problems** from the menu bar, or
- press `Ctrl+Shift+M` (`Cmd+Shift+M` on macOS), or
- open the Command Palette with `Ctrl+Shift+P`, run **View: Toggle Problems**,
  and choose the command.

Use the filter field to narrow the list by text or file. Selecting an entry
opens the affected location in the editor. Errors and warnings are also marked
in the file and in the editor's minimap.

If the bottom panel is visible but the Problems tab is not active, select the
**Problems** tab there. This is separate from the **Output** panel, which
contains extension log messages.

### Diagnostics scope and performance

Diagnostics are calculated for open ISG-CNC files by default. Use
`isg-cnc.diagnosticsMode` to choose how broadly the Problems view is populated:

- `openFiles`: analyze only open files and use the fewest resources.
- `workspace`: analyze every associated ISG-CNC file in the workspace.
- `selectedDirectories`: analyze only workspace-relative directories listed in
  `isg-cnc.diagnosticsDirectories`.

Workspace modes require a client that provides workspace folders. Language
servers started with `workspaceMode: "single-file"`, as used by the Monaco
integration, always keep open-document diagnostics and never scan files in the
background.

For example:

```json
{
  "isg-cnc.diagnosticsMode": "selectedDirectories",
  "isg-cnc.diagnosticsDirectories": ["programs", "cycles/custom"]
}
```

Each configured directory is resolved relative to every workspace folder.
`.isg-cnc-ignore` and `files.associations` are respected.

Analyzing more files increases language-server startup time, CPU usage, and
memory usage. `workspace` is the most expensive mode. For large projects,
prefer `openFiles` or use `selectedDirectories` to restrict background
diagnostics to relevant folders.

### Custom cycle diagnostics metadata

Cycle parameter diagnostics use the `cycles.json` bundled with the extension by default. Most users
do not need to change it.

Link a custom file only if:

- you develop or maintain custom cycles whose parameters differ from the bundled metadata,
- you need support for an older cycle version with different names, required parameters, types,
  ranges, or allowed values,
- or you intentionally validate a project against a controlled cycle metadata snapshot.

The custom file must be a valid `cycles.json` using the same schema as the
[`cycles.json` bundled in this repository](https://github.com/isg-stuttgart/vscode-isg-cnc/blob/develop/server/extension-resources-output/res/cycles.json).
Changing only a few fields in an unsupported format is not sufficient: the complete cycle entries
must still contain their normal descriptions, parameter lists, requirements, license, subcycle list,
and version fields.

#### Link through the Command Palette

1. Open the Command Palette with `Ctrl+Shift+P`.
2. Run **ISG-CNC: Link cycles.json for diagnostics**.
3. Select the desired JSON file.

Files inside a workspace are stored as relative workspace paths. Files outside the workspace are
stored as absolute paths. The link remains active until the setting is changed or cleared.

The extension watches the linked file. After a successful change, all open CNC documents are
revalidated automatically. Invalid JSON or invalid cycle metadata does not replace the last valid
metadata; VS Code shows an error message instead.

#### Set or clear the path manually

Open `.vscode/settings.json` and set:

```json
{
  "isg-cnc.cycleDiagnosticsPath": "config/cycles.json"
}
```

Relative paths are resolved from the first workspace folder. Absolute paths are also supported.
The `${workspaceFolder}` form is accepted as well:

```json
{
  "isg-cnc.cycleDiagnosticsPath": "${workspaceFolder}/config/cycles.json"
}
```

Set the value to an empty string or remove the setting to return to the `cycles.json` bundled with
the extension:

```json
{
  "isg-cnc.cycleDiagnosticsPath": ""
}
```

This setting affects diagnostics only. Cycle completion and hover continue to use the metadata bundled
with the extension because those features rely on the generated `genericCycles.json` format.
Consequently, a custom cycle can be validated correctly even if it does not yet have custom
completion or cycle documentation entries.

Variable values can be used by diagnostics when they are statically clear, for example a literal
`#VAR` initializer, the latest literal assignment, a previously assigned `P`-parameter, or an
arithmetic expression composed of statically known values. The parser supports the documented
operator precedence, square-bracket grouping, `V.*`/`P` references, arithmetic and trigonometric
functions, bit operations, comparisons, and logical operations; macros are not evaluated.

Assignments in control flow produce conservative "possible value" handling: a known invalid path is
reported as a warning rather than a definite error. Unknown or computed runtime values are not
converted into guessed errors. Arithmetic domains are also diagnosed, including `LN`, `LOG`,
`SQRT`, inverse trigonometric functions, angle singularities, division by zero, and invalid
bitwise/logical operands.

### Sub Program Comments
You can define doc comments for your subprograms, cycles, Goto-Labels, Goto-Blocknumber, variables like this:
```nc
#COMMENT BEGIN
  Some description
  @param parameterOne - Description of parameterOne
  @return returnName Description of returnName  
  **Some bold description between**
  @throws ErrorName Description of ErrorName
#COMMENT END
%L UP1...
```

The result will look like this: \
![Subprogram Hover](docs/images/subProgramComment.png)


Note the following:
- Doc comment must start with `#COMMENT BEGIN` and end with `#COMMENT END`
- Exception: For variables the priority of the doc comment is 1. doc-comment in front of its declaration and 2. a line comment behind it
- Content of the doc comment can be written your similar to [TypeDoc](https://typedoc.org/guides/doccomments/) comments
- Content will be rendered as markdown
- No restriction for used tags but we recommend standardised tags like `@param`, `@return` and `@throws`
- Doc comment for a not explicitly declared main program must be before any non-white-space character in the file
- Comment will be shown in the hover information of according declarations and the corresponding calls (or the GOTO Statement) 
- The `-` between a tag's name and its description is optional and will make no difference in the markdown rendering

## License

See license in [LICENSE](LICENSE)

## Known Issues

Please find and report issues on [git issues](https://github.com/isg-stuttgart/vscode-isg-cnc/issues).

## Release Notes

For release notes see [changlog.md](CHANGELOG.md).

## Testing of the extension

The development and test toolchain requires Node.js 22.13 or newer in the Node 22 release line, or Node.js 24 or newer. This requirement applies to development tools such as ESLint, not to installing the VS Code extension.

All extension utilities (client + server) are being tested by running mocha tests in
a vscode test instance with [electron](https://www.npmjs.com/package/@vscode/test-electron). \
The tests are located in the [test](src/test/suite) folder being split in client and server tests. \
The vscode test instance uses the [res](src/test/res) directory as workspace root, which contains some nc files for testing. \
If you want to run the tests within vscode, run the "Extension Tests" task in the vscode task menu. This will execute the tests in a new window.\
To run the tests via console, run `npm run test` in the root folder of the extension. 
This is also be done by a github action on pushes and pull requests.
In most cases one typescript source file is tested by one test file with the same name and the suffix `.test.ts`. Only when testing the server top level features like "Go to Definition" one file per feature is used. 


## Trademarks

The license does not grant permission to use the trade names, trademarks, service marks, logos or product names of ISG Industrielle Steuerungstechnik GmbH,
except as required for reasonable and customary use in describing the origin of the work and reproducing the content of any notice file.
All other brand names, product names, or trademarks belong to their respective holders.
ISG is not responsible for typographical or graphical errors that may appear in this document.
