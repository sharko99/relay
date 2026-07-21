import { open } from '@tauri-apps/plugin-dialog';
import { useEffect, useId, useRef, useState } from 'react';
import { openContextMenu } from '@/design-system/ContextMenu';
import { cn } from '@/design-system/cn';
import { FileIcon, FileMissingIcon, XIcon } from '@/design-system/icons';
import { VarInput } from '@/design-system/VarInput';
import { tr, useI18n } from '@/i18n';
import { commands, type FileBodyInfo } from '@/ipc';
import { useToast } from '@/stores/toast';

// The File body tab. The path input is the source of truth — it accepts
// `{{references}}` (interpolated at send, like every other request field) and
// `~` paths (expanded by the engine) — while drop and the native picker fill
// it with absolute paths. Dropped files arrive as HTML5 drops; their absolute
// paths come from the drag pasteboard (`dragged_file_paths`), since Tauri's
// native drag-drop handler stays disabled for the sidebar/canvas DnD.

type FileValue = { path: string; contentType: string | null };

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  for (v /= 1024; v >= 1024 && i < units.length - 1; i++) v /= 1024;
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function FileBody({
  value,
  extraVars,
  onChange,
}: {
  value: FileValue;
  /** Extra `{{…}}` names beyond vault keys (routine step paths). */
  extraVars?: string[];
  onChange: (value: FileValue) => void;
}) {
  const t = useI18n((s) => s.t);
  const [info, setInfo] = useState<FileBodyInfo | null>(null);
  const [dragging, setDragging] = useState(false);
  const statSeq = useRef(0);
  const contentTypeId = useId();

  const path = value.path.trim();
  const hasRefs = path.includes('{{');

  // Stat the typed path, debounced; drop/pick stat inline instead. Paths with
  // references only resolve at send, so they are never statted (and a vault
  // value in a path must not be resolved here).
  useEffect(() => {
    const seq = ++statSeq.current;
    if (path === '' || path.includes('{{')) {
      setInfo(null);
      return;
    }
    const timer = setTimeout(async () => {
      const next = await commands.inspectBodyFile(path);
      if (statSeq.current === seq) setInfo(next);
    }, 200);
    return () => clearTimeout(timer);
  }, [path]);

  const attach = async (nextPath: string) => {
    const next = await commands.inspectBodyFile(nextPath);
    if (next.isDir) {
      useToast.getState().show({ message: tr().requests.file.foldersNotSendable });
      return;
    }
    statSeq.current++;
    setInfo(next);
    onChange({ path: nextPath, contentType: next.contentType });
  };

  const choose = async () => {
    const picked = await open({ multiple: false, directory: false });
    if (typeof picked === 'string') void attach(picked);
  };

  const clear = () => onChange({ path: '', contentType: null });

  const isFileDrag = (e: React.DragEvent) => e.dataTransfer.types.includes('Files');

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: drop target, not a control — picking has its own button
    <div
      className="flex h-full flex-col gap-2 pt-3"
      onDragOver={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setDragging(true);
      }}
      onDragLeave={(e) => {
        // relatedTarget is what the drag entered; still inside → not a leave.
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
        setDragging(false);
      }}
      onDrop={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        setDragging(false);
        void (async () => {
          const paths = await commands.draggedFilePaths();
          if (paths.length === 0) {
            useToast.getState().show({ message: tr().requests.file.dropFailed });
            return;
          }
          await attach(paths[0]);
        })();
      }}
    >
      <div className="flex shrink-0 gap-2">
        <VarInput
          value={value.path}
          spellCheck={false}
          placeholder={t.requests.file.pathPlaceholder}
          extraSuggestions={extraVars}
          onChange={(nextPath) => onChange({ ...value, path: nextPath })}
          className="min-w-0 flex-1"
          inputClassName="w-full rounded-control border border-border bg-surface-2 px-3 py-2 font-mono text-[12.5px] text-fg placeholder:text-subtle focus-visible:border-accent"
        />
        <button
          type="button"
          onClick={() => void choose()}
          className="shrink-0 rounded-control border border-border bg-surface-2 px-3 text-xs font-medium text-fg transition-colors hover:border-border-strong"
        >
          {t.requests.file.choose}
        </button>
      </div>

      {path === '' ? (
        <button
          type="button"
          onClick={() => void choose()}
          className={cn(
            'flex min-h-32 flex-1 flex-col items-center justify-center gap-2 rounded-card border border-dashed border-border text-muted transition-colors',
            dragging
              ? 'border-accent bg-accent-soft text-accent'
              : 'hover:border-border-strong hover:text-fg',
          )}
        >
          <FileIcon size={20} aria-hidden />
          <span className="text-xs">{t.requests.file.dropHint}</span>
        </button>
      ) : (
        <>
          {hasRefs && (
            <StateCard
              icon={<FileIcon size={16} aria-hidden className="shrink-0 text-muted" />}
              title={t.requests.file.resolvesAtSend}
              dragging={dragging}
              onClear={clear}
            />
          )}
          {!hasRefs && info && info.exists && !info.isDir && (
            <StateCard
              icon={<FileIcon size={16} aria-hidden className="shrink-0 text-muted" />}
              title={info.fileName}
              detail={
                info.sizeBytes != null
                  ? `${formatBytes(info.sizeBytes)}${
                      info.modifiedMs != null
                        ? ` · ${t.requests.file.modified(
                            new Date(info.modifiedMs).toLocaleDateString(undefined, {
                              month: 'short',
                              day: 'numeric',
                              year: 'numeric',
                            }),
                          )}`
                        : ''
                    }`
                  : undefined
              }
              dragging={dragging}
              onClear={clear}
              onReveal={() => void commands.revealInFinder(path)}
            />
          )}
          {!hasRefs && info && info.exists && info.isDir && (
            <StateCard
              icon={
                <FileMissingIcon
                  size={16}
                  aria-hidden
                  className="shrink-0 text-status-client-error"
                />
              }
              title={t.requests.file.isFolder}
              detail={info.fileName}
              dragging={dragging}
              onClear={clear}
            />
          )}
          {!hasRefs && info && !info.exists && (
            <StateCard
              icon={
                <FileMissingIcon
                  size={16}
                  aria-hidden
                  className="shrink-0 text-status-client-error"
                />
              }
              title={t.requests.file.notFound}
              detail={info.fileName}
              dragging={dragging}
              onClear={clear}
            />
          )}

          <div className="flex shrink-0 items-center gap-2 pt-1">
            <label
              htmlFor={contentTypeId}
              title={t.requests.file.contentTypeTitle}
              className="text-xs text-muted"
            >
              Content-Type
            </label>
            <input
              id={contentTypeId}
              value={value.contentType ?? ''}
              spellCheck={false}
              placeholder={t.requests.file.nonePlaceholder}
              onChange={(e) =>
                onChange({ ...value, contentType: e.target.value === '' ? null : e.target.value })
              }
              className="w-56 rounded-control border border-border bg-surface-2 px-2 py-1 font-mono text-[11.5px] text-fg placeholder:text-subtle focus-visible:border-accent"
            />
          </div>
        </>
      )}
    </div>
  );
}

/** One card per path state: attached file, missing file, folder, references. */
function StateCard({
  icon,
  title,
  detail,
  dragging,
  onClear,
  onReveal,
}: {
  icon: React.ReactNode;
  title: string;
  detail?: string;
  dragging: boolean;
  onClear: () => void;
  onReveal?: () => void;
}) {
  const t = useI18n((s) => s.t);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: context-menu surface; actions have buttons
    <div
      onContextMenu={(e) =>
        openContextMenu(e, [
          ...(onReveal
            ? ([{ label: t.requests.file.revealInFinder, run: onReveal }, 'separator'] as const)
            : []),
          { label: t.requests.file.clear, run: onClear },
        ])
      }
      className={cn(
        'flex shrink-0 select-none items-center gap-2.5 rounded-card border bg-surface-2 py-2.5 pl-3 pr-2',
        dragging ? 'border-accent' : 'border-border',
      )}
    >
      {icon}
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12.5px] font-medium text-fg">{title}</p>
        {detail && <p className="truncate text-[11px] text-subtle">{detail}</p>}
      </div>
      <button
        type="button"
        title={t.requests.file.clear}
        onClick={onClear}
        className="shrink-0 rounded-control p-1.5 text-muted transition-colors hover:bg-surface-3 hover:text-fg"
      >
        <XIcon size={12} weight="bold" aria-hidden />
      </button>
    </div>
  );
}
