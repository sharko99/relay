import { open } from '@tauri-apps/plugin-dialog';
import { useCallback, useEffect, useState } from 'react';
import { GlobeIcon, ShieldCheckIcon, WarningCircleIcon } from '@/design-system/icons';
import { OverlayModal } from '@/design-system/OverlayModal';
import type { ClientCert, ProxyInput, SecretUpdate } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { useToast } from '@/stores/toast';
import { useUI } from '@/stores/ui';
import { useWorkspace } from '@/stores/workspace';
import { DnsCombobox } from './DnsCombobox';
import { isIpAddress } from './dnsPresets';

// Machine-local network settings for the active workspace: an HTTP(S)/SOCKS
// proxy, mTLS client certificates, and extra trusted CA roots. These never enter
// the shareable workspace YAML — cert entries are absolute machine paths and the
// proxy password lives in the OS keychain (write-only across this UI).

const CERT_FILTERS = [{ name: 'PEM certificate', extensions: ['pem', 'crt', 'cer', 'key'] }];

async function pickPem(): Promise<string | null> {
  const picked = await open({ multiple: false, directory: false, filters: CERT_FILTERS });
  return typeof picked === 'string' ? picked : null;
}

function fileName(path: string): string {
  return path.split(/[/\\]/).pop() || path;
}

const toast = (message: string) => useToast.getState().show({ message });

export function NetworkSettings() {
  const closeNetwork = useUI((s) => s.closeNetwork);
  const root = useWorkspace((s) => s.root);

  const [proxyEnabled, setProxyEnabled] = useState(false);
  const [url, setUrl] = useState('');
  const [noProxy, setNoProxy] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [hasPassword, setHasPassword] = useState(false);
  const [clearPassword, setClearPassword] = useState(false);

  const [certs, setCerts] = useState<ClientCert[]>([]);
  const [caCerts, setCaCerts] = useState<string[]>([]);

  const [dnsEnabled, setDnsEnabled] = useState(false);
  const [dns, setDns] = useState('');

  const load = useCallback(async () => {
    if (!root) return;
    const s = await commands.networkSettings(root);
    setProxyEnabled(s.proxy != null);
    setUrl(s.proxy?.url ?? '');
    setNoProxy((s.proxy?.noProxy ?? []).join(', '));
    setUsername(s.proxy?.username ?? '');
    setHasPassword(s.proxy?.hasPassword ?? false);
    setPassword('');
    setClearPassword(false);
    setCerts(s.clientCerts);
    setCaCerts(s.extraCaCerts);
    setDnsEnabled(s.dns != null);
    setDns(s.dns ?? '');
  }, [root]);

  useEffect(() => {
    void load();
  }, [load]);

  // Turning the proxy off clears it on disk right away (so there's nothing to
  // "Save"), but keeps the typed fields around in case it's toggled back on.
  const disableProxy = async () => {
    setProxyEnabled(false);
    setHasPassword(false);
    setClearPassword(false);
    if (!root) return;
    try {
      unwrap(await commands.saveNetworkProxy(root, null, { type: 'keep' }));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  };

  const saveProxy = async () => {
    if (!root) return;
    if (!url.trim()) {
      toast('Proxy URL required');
      return;
    }
    const proxy: ProxyInput = {
      url: url.trim(),
      noProxy: noProxy.split(/[\s,]+/).filter(Boolean),
      username: username.trim() || null,
    };
    const secret: SecretUpdate = clearPassword
      ? { type: 'clear' }
      : password
        ? { type: 'set', value: password }
        : { type: 'keep' };
    try {
      unwrap(await commands.saveNetworkProxy(root, proxy, secret));
      toast('Proxy saved');
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  };

  const addCert = async () => {
    const path = await pickPem();
    if (!path) return;
    // Unsaved until a host is entered (the id fills in on first save).
    setCerts((cs) => [...cs, { id: '', host: '', path, format: 'pem' }]);
  };

  const commitCert = async (index: number) => {
    if (!root) return;
    const cert = certs[index];
    if (!cert?.host.trim() || !cert.path) return;
    try {
      const id = unwrap(
        await commands.saveClientCert(root, cert.id || null, cert.host.trim(), cert.path),
      );
      setCerts((cs) => cs.map((c, i) => (i === index ? { ...c, id } : c)));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  };

  const removeCert = async (index: number) => {
    const cert = certs[index];
    setCerts((cs) => cs.filter((_, i) => i !== index));
    if (root && cert?.id) {
      try {
        unwrap(await commands.deleteClientCert(root, cert.id));
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e));
      }
    }
  };

  const saveCa = async (paths: string[]) => {
    setCaCerts(paths);
    if (!root) return;
    try {
      unwrap(await commands.saveExtraCaCerts(root, paths));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  };

  const addCa = async () => {
    const path = await pickPem();
    if (!path || caCerts.includes(path)) return;
    await saveCa([...caCerts, path]);
  };

  const persistDns = async (value: string) => {
    if (!root) return;
    try {
      unwrap(await commands.saveNetworkDns(root, value.trim() || null));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  };

  const onDnsChange = (value: string) => {
    setDns(value);
    // Persist once it's a valid IP (or cleared); stay quiet on partial input.
    if (value.trim() === '' || isIpAddress(value)) void persistDns(value);
  };

  const toggleDns = (on: boolean) => {
    setDnsEnabled(on);
    if (!on) {
      setDns('');
      void persistDns('');
    }
  };

  return (
    <OverlayModal
      onClose={closeNetwork}
      backdrop="dim"
      panelClassName="flex h-full max-h-[640px] w-full max-w-2xl flex-col overflow-hidden rounded-card border border-border bg-surface shadow-pop"
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3">
        <span className="text-sm font-semibold text-fg">Network</span>
        <span className="text-[11px] text-subtle">Proxy and certificates for this workspace</span>
        <button
          type="button"
          onClick={closeNetwork}
          className="ml-auto flex size-7 items-center justify-center rounded-control text-muted hover:bg-surface-2 hover:text-fg"
        >
          ✕
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4">
        {/* ── Proxy ─────────────────────────────────────────────────── */}
        <section className="space-y-3">
          <header className="flex items-center gap-2">
            <GlobeIcon className="size-4 text-muted" />
            <h3 className="text-xs font-semibold text-fg">Proxy</h3>
            <label className="ml-auto flex items-center gap-1.5 text-xs text-muted">
              <input
                type="checkbox"
                checked={proxyEnabled}
                onChange={(e) => {
                  if (e.target.checked) setProxyEnabled(true);
                  else void disableProxy();
                }}
              />
              Enabled
            </label>
          </header>

          {proxyEnabled && (
            <div className="space-y-2 pl-6">
              <Field label="URL">
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="http://proxy.corp:8080"
                  className={inputClass}
                />
              </Field>
              <Field label="Bypass">
                <input
                  value={noProxy}
                  onChange={(e) => setNoProxy(e.target.value)}
                  placeholder="localhost, .internal"
                  className={inputClass}
                />
              </Field>
              <Field label="Username">
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="optional"
                  className={inputClass}
                />
              </Field>
              <Field label="Password">
                <div className="flex flex-1 items-center gap-2">
                  <input
                    type="password"
                    value={password}
                    disabled={clearPassword}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={
                      clearPassword ? 'Will be removed' : hasPassword ? '•••••• stored' : 'optional'
                    }
                    className={inputClass}
                  />
                  {hasPassword && !password && (
                    <button
                      type="button"
                      onClick={() => setClearPassword((v) => !v)}
                      className="shrink-0 text-[11px] text-muted hover:text-status-server-error"
                    >
                      {clearPassword ? 'Keep' : 'Clear'}
                    </button>
                  )}
                </div>
              </Field>
            </div>
          )}

          {proxyEnabled && (
            <div className="pl-6">
              <button
                type="button"
                onClick={() => void saveProxy()}
                className="rounded-control bg-accent px-3 py-1 text-xs font-medium text-accent-fg hover:opacity-90"
              >
                Save proxy
              </button>
            </div>
          )}
        </section>

        {/* ── Custom DNS ────────────────────────────────────────────── */}
        <section className="space-y-3 border-t border-border pt-5">
          <header className="flex items-center gap-2">
            <h3 className="text-xs font-semibold text-fg">Custom DNS</h3>
            <label className="ml-auto flex items-center gap-1.5 text-xs text-muted">
              <input
                type="checkbox"
                checked={dnsEnabled}
                onChange={(e) => toggleDns(e.target.checked)}
              />
              Enabled
            </label>
          </header>

          {dnsEnabled && (
            <div className="space-y-1.5 pl-6">
              <DnsCombobox value={dns} onChange={onDnsChange} />
              {dns.trim() !== '' && !isIpAddress(dns) && (
                <div className="flex items-center gap-1.5 text-[11px] text-status-client-error">
                  <WarningCircleIcon className="size-3.5 shrink-0" />
                  <span>Not a valid IP address</span>
                </div>
              )}
              <p className="text-[11px] text-subtle">
                Resolves direct requests through this server. A proxy does its own DNS.
              </p>
            </div>
          )}
        </section>

        {/* ── Client certificates (mTLS) ────────────────────────────── */}
        <section className="space-y-3 border-t border-border pt-5">
          <header className="flex items-center gap-2">
            <ShieldCheckIcon className="size-4 text-muted" />
            <h3 className="text-xs font-semibold text-fg">Client certificates</h3>
            <button
              type="button"
              onClick={() => void addCert()}
              className="ml-auto rounded-control px-2 py-1 text-xs text-muted hover:bg-surface-2 hover:text-fg"
            >
              Add
            </button>
          </header>

          <div className="space-y-1.5 pl-6">
            {certs.length === 0 && (
              <p className="text-[11px] text-subtle">
                Present a certificate to hosts that require mutual TLS.
              </p>
            )}
            {certs.map((cert, i) => (
              <div key={cert.id || `new-${i}`} className="flex items-center gap-2">
                <input
                  value={cert.host}
                  onChange={(e) =>
                    setCerts((cs) =>
                      cs.map((c, j) => (j === i ? { ...c, host: e.target.value } : c)),
                    )
                  }
                  onBlur={() => void commitCert(i)}
                  placeholder="api.example.com"
                  className={`${inputClass} max-w-[220px]`}
                />
                <span
                  className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted"
                  title={cert.path}
                >
                  {fileName(cert.path)}
                </span>
                <button
                  type="button"
                  onClick={() => void removeCert(i)}
                  className="shrink-0 text-muted hover:text-status-server-error"
                >
                  ✕
                </button>
              </div>
            ))}
            <p className="pt-1 text-[11px] text-subtle">
              PEM with an unencrypted private key. Convert a .p12:{' '}
              <code className="font-mono text-muted">
                openssl pkcs12 -in cert.p12 -out cert.pem -nodes
              </code>
            </p>
          </div>
        </section>

        {/* ── Trusted CA certificates ───────────────────────────────── */}
        <section className="space-y-3 border-t border-border pt-5">
          <header className="flex items-center gap-2">
            <h3 className="text-xs font-semibold text-fg">Trusted CA certificates</h3>
            <button
              type="button"
              onClick={() => void addCa()}
              className="ml-auto rounded-control px-2 py-1 text-xs text-muted hover:bg-surface-2 hover:text-fg"
            >
              Add
            </button>
          </header>

          <div className="space-y-1.5 pl-6">
            {caCerts.length === 0 && (
              <p className="text-[11px] text-subtle">
                Trust a private root, e.g. a corporate TLS-inspecting proxy.
              </p>
            )}
            {caCerts.map((path) => (
              <div key={path} className="flex items-center gap-2">
                <span
                  className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted"
                  title={path}
                >
                  {fileName(path)}
                </span>
                <button
                  type="button"
                  onClick={() => void saveCa(caCerts.filter((p) => p !== path))}
                  className="shrink-0 text-muted hover:text-status-server-error"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        </section>
      </div>
    </OverlayModal>
  );
}

const inputClass =
  'min-w-0 flex-1 rounded-control border border-border bg-surface-2 px-2 py-1 text-xs text-fg placeholder:text-subtle focus-visible:border-accent focus-visible:outline-none';

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is passed in as children
    <label className="flex items-center gap-3">
      <span className="w-20 shrink-0 text-[11px] text-muted">{label}</span>
      {children}
    </label>
  );
}
