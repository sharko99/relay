import { commands } from '@/ipc';

// Installed external editors, probed once at startup — menus and toasts are
// built imperatively, so a module cache is enough.

const EDITOR_LABEL: Record<string, string> = { vscode: 'VS Code', cursor: 'Cursor' };

let installed: string[] = [];
void commands.availableEditors().then((list) => {
  installed = list;
});

export function installedEditors(): string[] {
  return installed;
}

export function editorLabel(id: string): string {
  return EDITOR_LABEL[id] ?? id;
}
