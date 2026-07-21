import { useEffect, useState } from 'react';
import { CodeEditor } from '@/design-system/CodeEditor';
import { cn } from '@/design-system/cn';
import { OverlayModal } from '@/design-system/OverlayModal';
import { KeyValueEditor } from '@/features/requests/KeyValueEditor';
import { useI18n } from '@/i18n';
import type { McpServerConfig, McpTool, McpToolResult } from '@/ipc';
import { useMcp } from '@/stores/mcp';
import { useToast } from '@/stores/toast';

/** Build a minimal argument skeleton from a tool's JSON Schema. */
function schemaSkeleton(schemaJson: string): string {
  try {
    const schema = JSON.parse(schemaJson);
    const props = schema?.properties ?? {};
    const obj: Record<string, unknown> = {};
    for (const [key, def] of Object.entries<{ type?: string }>(props)) {
      obj[key] =
        def.type === 'number' || def.type === 'integer'
          ? 0
          : def.type === 'boolean'
            ? false
            : def.type === 'array'
              ? []
              : def.type === 'object'
                ? {}
                : '';
    }
    return JSON.stringify(obj, null, 2);
  } catch {
    return '{}';
  }
}

export function McpManager() {
  const t = useI18n((s) => s.t);
  const servers = useMcp((s) => s.servers);
  const closeManager = useMcp((s) => s.closeManager);
  const addServer = useMcp((s) => s.addServer);

  const [selectedId, setSelectedId] = useState<string | null>(servers[0]?.id ?? null);

  const selected = servers.find((s) => s.id === selectedId) ?? null;

  return (
    <OverlayModal
      onClose={closeManager}
      backdrop="dim"
      panelClassName="flex h-full max-h-[680px] w-full max-w-4xl flex-col overflow-hidden rounded-card border border-border bg-surface shadow-pop"
    >
      <ServeSection onClose={closeManager} />
      <div className="flex min-h-0 flex-1">
        <ServerList
          selectedId={selectedId}
          onSelect={setSelectedId}
          onAdd={async () => {
            const id = await addServer();
            if (id) setSelectedId(id);
          }}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center border-b border-border px-4 py-3">
            <span className="text-sm font-semibold">
              {selected ? selected.name : t.integrations.mcp.title}
            </span>
          </div>
          {selected ? (
            <ServerPanel key={selected.id} server={selected} />
          ) : (
            <div className="flex flex-1 items-center justify-center text-sm text-subtle">
              {t.integrations.mcp.emptyState}
            </div>
          )}
        </div>
      </div>
    </OverlayModal>
  );
}

/** Relay's own MCP server: agents (Claude Code, Claude Desktop) connect here. */
function ServeSection({ onClose }: { onClose: () => void }) {
  const t = useI18n((s) => s.t);
  const serve = useMcp((s) => s.serve);
  const running = useMcp((s) => s.serveRunning);
  const setEnabled = useMcp((s) => s.setServeEnabled);

  const url = `http://127.0.0.1:${serve.port}/mcp`;

  return (
    <div className="flex items-center gap-3 border-b border-border bg-surface-2/40 px-4 py-3">
      <span
        className={cn(
          'size-1.5 shrink-0 rounded-full',
          running ? 'bg-status-success' : 'bg-border-strong',
        )}
      />
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="shrink-0 text-sm font-semibold">{t.integrations.mcp.serveTitle}</span>
        {running ? (
          <span className="truncate font-mono text-[11px] text-muted">{url}</span>
        ) : (
          <span className="truncate text-[11px] text-subtle">{t.integrations.mcp.serveHint}</span>
        )}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {running && (
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(`claude mcp add --transport http relay ${url}`);
              useToast.getState().show({ message: t.integrations.mcp.setupCommandCopied });
            }}
            className="rounded-control bg-surface-2 px-3 py-1.5 text-xs font-medium text-fg hover:bg-surface-3"
          >
            {t.integrations.mcp.copySetupCommand}
          </button>
        )}
        <button
          type="button"
          onClick={() => void setEnabled(!serve.enabled)}
          className={cn(
            'rounded-control px-3 py-1.5 text-xs font-semibold',
            serve.enabled
              ? 'bg-surface-2 text-fg hover:bg-surface-3'
              : 'bg-accent text-accent-fg hover:opacity-90',
          )}
        >
          {serve.enabled ? t.integrations.mcp.turnOff : t.integrations.mcp.turnOn}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="flex size-7 items-center justify-center rounded-control text-muted hover:bg-surface-2 hover:text-fg"
        >
          ✕
        </button>
      </div>
    </div>
  );
}

function ServerList({
  selectedId,
  onSelect,
  onAdd,
}: {
  selectedId: string | null;
  onSelect: (id: string) => void;
  onAdd: () => void;
}) {
  const t = useI18n((s) => s.t);
  const servers = useMcp((s) => s.servers);
  const info = useMcp((s) => s.info);

  return (
    <div className="flex w-52 shrink-0 flex-col border-r border-border bg-surface-2">
      <div className="flex items-center justify-between px-3 py-3">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-subtle">
          {t.integrations.mcp.servers}
        </span>
        <button
          type="button"
          onClick={onAdd}
          className="flex size-5 items-center justify-center rounded-control text-muted hover:bg-surface-3 hover:text-fg"
          title={t.integrations.mcp.addServer}
        >
          <span className="text-base leading-none">+</span>
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-1.5">
        {servers.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => onSelect(s.id)}
            className={cn(
              'flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-[13px]',
              s.id === selectedId ? 'bg-surface text-fg shadow-pane' : 'text-muted hover:text-fg',
            )}
          >
            <span
              className={cn(
                'size-1.5 shrink-0 rounded-full',
                info[s.id] ? 'bg-status-success' : 'bg-border-strong',
              )}
            />
            <span className="truncate">{s.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function ServerPanel({ server }: { server: McpServerConfig }) {
  const t = useI18n((s) => s.t);
  const info = useMcp((s) => s.info[server.id]);
  const tools = useMcp((s) => s.tools[server.id]) ?? [];
  const resources = useMcp((s) => s.resources[server.id]) ?? [];
  const connecting = useMcp((s) => s.connecting[server.id]) ?? false;
  const update = useMcp((s) => s.updateServer);
  const connect = useMcp((s) => s.connect);
  const disconnect = useMcp((s) => s.disconnect);
  const remove = useMcp((s) => s.removeServer);

  const [tool, setTool] = useState<McpTool | null>(null);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      <div className="grid grid-cols-[5rem_1fr] items-center gap-x-3 gap-y-2">
        <Label>{t.common.name}</Label>
        <Field value={server.name} onChange={(v) => update(server.id, { name: v })} />
        <Label>{t.integrations.mcp.command}</Label>
        <Field value={server.command} mono onChange={(v) => update(server.id, { command: v })} />
        <Label>{t.integrations.mcp.args}</Label>
        <textarea
          value={(server.args ?? []).join('\n')}
          spellCheck={false}
          placeholder={'-y\n@modelcontextprotocol/server-filesystem\n/path'}
          onChange={(e) => update(server.id, { args: e.target.value.split('\n').filter(Boolean) })}
          className="min-h-16 w-full resize-y rounded-control border border-border bg-surface-2 px-2.5 py-1.5 font-mono text-[12px] text-fg placeholder:text-subtle focus-visible:border-accent"
        />
        <Label>{t.integrations.mcp.env}</Label>
        <div className="rounded-control border border-border">
          <KeyValueEditor
            items={server.env ?? []}
            namePlaceholder="VAR"
            onChange={(env) => update(server.id, { env })}
          />
        </div>
      </div>

      <div className="mt-4 flex items-center gap-2">
        {info ? (
          <button
            type="button"
            onClick={() => void disconnect(server.id)}
            className="rounded-control bg-surface-2 px-3 py-1.5 text-xs font-medium text-fg hover:bg-surface-3"
          >
            {t.integrations.mcp.disconnect}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void connect(server.id)}
            disabled={connecting}
            className="rounded-control bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg hover:opacity-90 disabled:opacity-50"
          >
            {connecting ? t.integrations.mcp.connecting : t.integrations.mcp.connect}
          </button>
        )}
        <button
          type="button"
          onClick={() => void remove(server.id)}
          className="ml-auto rounded-control px-2 py-1.5 text-xs text-muted hover:bg-surface-2 hover:text-status-server-error"
        >
          {t.common.remove}
        </button>
      </div>

      {info && (
        <div className="mt-4 border-t border-border pt-4">
          <p className="mb-3 text-[11px] text-subtle">
            {t.integrations.mcp.connectedInfo(info.name, info.version, info.protocolVersion)}
          </p>

          <SectionTitle>{t.integrations.mcp.tools(tools.length)}</SectionTitle>
          <div className="mb-3 flex flex-wrap gap-1.5">
            {tools.map((t) => (
              <button
                key={t.name}
                type="button"
                onClick={() => setTool(t)}
                title={t.description ?? undefined}
                className={cn(
                  'rounded-pill px-2.5 py-1 font-mono text-[11px] transition-colors',
                  tool?.name === t.name
                    ? 'bg-accent text-accent-fg'
                    : 'bg-surface-2 text-muted hover:text-fg',
                )}
              >
                {t.name}
              </button>
            ))}
          </div>

          {tool && <ToolInvoker serverId={server.id} tool={tool} />}

          {resources.length > 0 && (
            <div className="mt-4">
              <SectionTitle>{t.integrations.mcp.resources(resources.length)}</SectionTitle>
              <ul className="mt-1 space-y-0.5">
                {resources.map((r) => (
                  <li key={r.uri} className="truncate font-mono text-[11px] text-muted">
                    {r.name} <span className="text-subtle">· {r.uri}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ToolInvoker({ serverId, tool }: { serverId: string; tool: McpTool }) {
  const t = useI18n((s) => s.t);
  const callTool = useMcp((s) => s.callTool);
  const [args, setArgs] = useState(() => schemaSkeleton(tool.inputSchemaJson));
  const [result, setResult] = useState<McpToolResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [calling, setCalling] = useState(false);

  // Reset the form when the selected tool changes.
  useEffect(() => {
    setArgs(schemaSkeleton(tool.inputSchemaJson));
    setResult(null);
    setError(null);
  }, [tool]);

  const run = async () => {
    setCalling(true);
    setError(null);
    try {
      setResult(await callTool(serverId, tool.name, args));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setResult(null);
    } finally {
      setCalling(false);
    }
  };

  return (
    <div className="rounded-card border border-border bg-surface-2/40 p-3">
      {tool.description && <p className="mb-2 text-[11px] text-muted">{tool.description}</p>}
      <div className="h-28 overflow-hidden rounded-control border border-border bg-surface">
        <CodeEditor language="json" value={args} onChange={setArgs} />
      </div>
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          onClick={() => void run()}
          disabled={calling}
          className="rounded-control bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg hover:opacity-90 disabled:opacity-50"
        >
          {calling ? t.integrations.mcp.calling : t.integrations.mcp.callTool(tool.name)}
        </button>
      </div>

      {error && <p className="mt-2 font-mono text-[11px] text-status-server-error">{error}</p>}
      {result && (
        <pre
          className={cn(
            'mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-control border border-border bg-surface p-2 font-mono text-[11.5px]',
            result.isError ? 'text-status-server-error' : 'text-fg',
          )}
        >
          {result.content.map((c) => c.text ?? `[${c.contentType}]`).join('\n') ||
            t.integrations.mcp.noContent}
        </pre>
      )}
    </div>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return <span className="text-[11px] font-medium text-subtle">{children}</span>;
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-subtle">
      {children}
    </p>
  );
}

function Field({
  value,
  onChange,
  mono,
}: {
  value: string;
  onChange: (v: string) => void;
  mono?: boolean;
}) {
  return (
    <input
      value={value}
      spellCheck={false}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        'w-full rounded-control border border-border bg-surface-2 px-2.5 py-1.5 text-[13px] text-fg focus-visible:border-accent',
        mono && 'font-mono text-[12px]',
      )}
    />
  );
}
