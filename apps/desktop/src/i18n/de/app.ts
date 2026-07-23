import type { Messages } from '../messages';

export const app: Messages['app'] = {
  moveToTrashTitle: (n) =>
    n === 1 ? 'In den Papierkorb legen?' : `${n} Objekte in den Papierkorb legen?`,
  moveToTrashMessage: 'Gelöschte Objekte landen im Papierkorb des Systems.',
  moveToTrash: 'In den Papierkorb legen',
  openToExport: 'Zum Exportieren eine Anfrage oder Routine öffnen',
  reloadedFromDisk: 'Von der Festplatte neu geladen',
  emptyState: 'Anfrage auswählen oder ⌘N drücken, um eine zu erstellen.',
};
