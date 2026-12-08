# Visual Studio Code extension for ISG CNC

[Installation](installation.md)  
[Configuration](configuration.md)  
[FAQ](faq.md)  

## Configuration

### Color Theme

Because of plug-in specific syntax highlighting (we use own scope names) you should select a color theme. You can choose between isg-dark or isg-light.  

- Choose your favorite color theme

![change color theme](images/vscode-isg-cnc_change_color_theme.png)

### Common setting information

You can change some more settings, the shown settings are the default settings:  
There are some settings to prepare the extension. The Browser path and the ISG documentation path must be set correctly. You can easily change it at the extensionsettings.

You can change the settings in the graphical settings in visual studio code.
The ISG CNC settings are grouped into **Editing**, **Documentation**,
**Diagnostics**, and **Troubleshooting**.

![settings](images/vscode-isg-cnc_settings.png)

- You can reset every setting by clicking the marked button and choose reset setting.  

![reset settings](images/vscode-isg-cnc_reset_setting.png)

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

### Workspace diagnostics

`isg-cnc.diagnosticsMode` controls which ISG-CNC files are analyzed.
`isg-cnc.diagnosticsDirectories` is only used when this mode is set to
`selectedDirectories`.

Available modes:

- `openFiles` (default): analyze only open files.
- `workspace`: analyze all associated ISG-CNC files in the workspace.
- `selectedDirectories`: analyze only the workspace-relative directories listed
  in `isg-cnc.diagnosticsDirectories`.

Clients using `workspaceMode: "single-file"`, such as the Monaco integration,
ignore workspace scan modes and continue to analyze only the open document.

For example, the following workspace setting analyzes CNC files below the
`programs` and `cycles/custom` directories in each workspace folder:

```json
{
  "isg-cnc.diagnosticsMode": "selectedDirectories",
  "isg-cnc.diagnosticsDirectories": ["programs", "cycles/custom"]
}
```

Background diagnostics respect `.isg-cnc-ignore` and `files.associations`.
Analyzing more files increases language-server startup time, CPU usage, and
memory usage. `workspace` is the most expensive mode. For large projects,
prefer `openFiles` or restrict background analysis with `selectedDirectories`.

### Documentation settings

- Check the correct path to your documentation. [Default is ISG online documentation](https://www.isg-stuttgart.de/fileadmin/kernel/kernel-html)

![settings documentation](images/vscode-isg-cnc_documentation_settings.png)

- Check the correct path to your browser for linux or windows.

![settings browser](images/vscode-isg-cnc_browser_settings.png)
