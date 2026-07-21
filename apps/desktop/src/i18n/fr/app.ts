import type { Messages } from '../messages';

export const app: Messages['app'] = {
  moveToTrashTitle: (n) =>
    n === 1 ? 'Placer dans la corbeille ?' : `Placer ${n} éléments dans la corbeille ?`,
  moveToTrashMessage: 'Les éléments supprimés vont dans la corbeille du système.',
  moveToTrash: 'Placer dans la corbeille',
  openToExport: 'Ouvrez une requête ou une routine à exporter',
  reloadedFromDisk: 'Rechargé depuis le disque',
  emptyState: 'Sélectionnez une requête, ou appuyez sur ⌘N pour en créer une.',
};
