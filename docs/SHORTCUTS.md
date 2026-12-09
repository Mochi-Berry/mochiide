# Keyboard Shortcuts

The primary SFC frontend listens globally for these shortcuts. Use `Cmd` instead
of `Ctrl` on macOS.

## Workspace

| Action | Shortcut | Notes |
| --- | --- | --- |
| Save active file now | `Ctrl+S` | Cancels the autosave debounce and writes immediately |
| New file | `Ctrl+N` | Opens the New File dialog |
| New project | `Ctrl+Shift+N` | Opens the New Project dialog |
| Open folder on disk | `Ctrl+O` | Opens the folder picker |
| Quick Open | `Ctrl+P` | Search all editable files by relative path |
| Toggle explorer drawer | `Ctrl+B` | Shows/hides the mobile drawer |
| Focus explorer | `Ctrl+Shift+E` | Closes the active dialog and opens the drawer if hidden |
| Refresh workspace | `Ctrl+Shift+R` | Rescans disk; does not reload the browser |
| Close active tab | `Ctrl+W` | Keeps at least one tab open |

## Dialogs

| Action | Shortcut | Notes |
| --- | --- | --- |
| Show shortcuts | `F1` | Opens this reference in the app |
| Close dialog | `Esc` | Closes the active modal first |
| Close drawer | `Esc` | Closes the explorer drawer when no modal is open |
| Quick Open navigation | `Up` / `Down` | Moves the selection |
| Quick Open confirm | `Enter` | Opens the selected file |
| Quick Open cancel | `Esc` | Closes Quick Open |
| Folder picker go | `Enter` | In the path field, navigates to the typed path |

## Behavior Details

- Shortcuts are registered on `window` by `App.vue`.
- `Ctrl+S`, `Ctrl+N`, `Ctrl+O`, `Ctrl+P`, `Ctrl+B`, `Ctrl+Shift+N`,
  `Ctrl+Shift+E`, `Ctrl+Shift+R`, and `Ctrl+W` call `preventDefault()` to avoid
  browser defaults such as closing the tab or opening a new window.
- Quick Open lists non-media, non-extension files from the current workspace.
- Saving targets the active file only. Inactive tabs keep their in-memory content
  and are saved when edited.
- Rename and delete use browser prompt/confirm dialogs; there is no inline F2
  rename shortcut yet.
