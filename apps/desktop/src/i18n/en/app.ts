/** App shell: keymap confirms, menu-routing toasts, the empty state. */
export const app = {
  moveToTrashTitle: (n: number) => (n === 1 ? 'Move to Trash?' : `Move ${n} items to Trash?`),
  moveToTrashMessage: 'Deleted items go to the system Trash.',
  moveToTrash: 'Move to Trash',
  openToExport: 'Open a request or routine to export',
  reloadedFromDisk: 'Reloaded from disk',
  emptyState: 'Select a request, or press ⌘N to create one.',
};
