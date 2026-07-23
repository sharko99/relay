/** Guide modal chrome. Guide content (titles, pages) stays English in v1. */
import type { Messages } from '../messages';

export const guides: Messages['guides'] = {
  page: (n: number) => `Seite ${n}`,
};
