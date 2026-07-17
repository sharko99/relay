import { useEffect, useRef } from 'react';

interface IpcEvent<T> {
  listen: (handler: (event: { payload: T }) => void) => Promise<() => void>;
}

/**
 * Subscribe to a tauri-specta event for the component's lifetime. Handles the
 * async-listen race (unlisten resolving after unmount) once, so callers don't
 * repeat the disposed-flag dance. The latest handler is always invoked, so
 * inline closures are fine.
 */
export function useIpcEvent<T>(event: IpcEvent<T>, handler: (payload: T) => void): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void event
      .listen((e) => handlerRef.current(e.payload))
      .then((u) => {
        if (disposed) u();
        else unlisten = u;
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [event]);
}
