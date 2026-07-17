import { create } from 'zustand';

// "Export as code" dialog state. The target is a file path plus kind, so
// the dialog works from any surface (palette, context menu, native menu)
// without requiring the routine/request to be open.

export interface ExportCodeTarget {
  kind: 'routine' | 'request';
  path: string;
}

interface ExportCodeState {
  target: ExportCodeTarget | null;
  openDialog: (target: ExportCodeTarget) => void;
  closeDialog: () => void;
}

export const useExportCode = create<ExportCodeState>((set) => ({
  target: null,
  openDialog: (target) => set({ target }),
  closeDialog: () => set({ target: null }),
}));
