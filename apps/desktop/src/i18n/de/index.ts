import type { Messages } from '../messages';
import { app } from './app';
import { common } from './common';
import { exportCode } from './exportCode';
import { guides } from './guides';
import { integrations } from './integrations';
import { palette } from './palette';
import { preferences } from './preferences';
import { requests } from './requests';
import { routines } from './routines';
import { sidebar } from './sidebar';
import { vaults } from './vaults';

/** The German dictionary. Every area module is annotated with its `Messages`
 *  slice, so parity with English is enforced by the compiler. */
export const de: Messages = {
  app,
  common,
  exportCode,
  guides,
  integrations,
  palette,
  preferences,
  requests,
  routines,
  sidebar,
  vaults,
};
