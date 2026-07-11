import type { HttpRequest } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { mergeParamsFromUrl } from './urlParams';

/** Whether pasted text looks like a curl command (sync — for the paste guard). */
export const isCurlCommand = (text: string) => /^\s*curl\s/.test(text);

/** Parse a curl command into a request (URL query params merged in), or null if
 *  it isn't parseable. Shared by the request bar, the step editor, and the
 *  canvas curl-paste. */
export async function importCurlText(text: string): Promise<HttpRequest | null> {
  try {
    const imported = unwrap(await commands.importCurl(text));
    return { ...imported, query: mergeParamsFromUrl(imported.query, imported.url) };
  } catch {
    return null;
  }
}
