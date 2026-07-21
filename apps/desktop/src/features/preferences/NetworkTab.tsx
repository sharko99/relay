import { open } from '@tauri-apps/plugin-dialog';
import { useCallback, useEffect, useState } from 'react';
import { WarningCircleIcon, XIcon } from '@/design-system/icons';
import { tr, useI18n } from '@/i18n';
import type { ClientCert, ProxyInput, SecretUpdate } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { useToast } from '@/stores/toast';
import { useWorkspace } from '@/stores/workspace';
import { DnsCombobox } from './DnsCombobox';
import { isIpAddress } from './dnsPresets';
import { Field, Section, settingsInput, TabBody } from './settingsChrome';

// Machine-local network settings for the active workspace: an HTTP(S)/SOCKS
// proxy, mTLS client certificates, extra trusted CA roots, and a custom DNS
// server. These never enter the shareable workspace YAML — cert paths are
// absolute and the proxy password lives in the OS keychain (write-only here).

async function pickPem(): Promise<string | null> {
  const picked = await open({
    multiple: false,
    directory: false,
    filters: [
      { name: tr().preferences.network.pemFilter, extensions: ['pem', 'crt', 'cer', 'key'] },
    ],
  });
  return typeof picked === 'string' ? picked : null;
}

function fileName(path: string): string {
  return path.split(/[/\\]/).pop() || path;
}

const toast = (message: string) => useToast.getState().show({ message });

export function NetworkTab() {
  const t = useI18n((s) => s.t);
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
      toast(t.preferences.network.proxyUrlRequired);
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
      toast(t.preferences.network.proxySaved);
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
    <TabBody>
      <Section
        title={t.preferences.network.proxy}
        action={
          <EnabledToggle
            checked={proxyEnabled}
            onChange={(on) => {
              if (on) setProxyEnabled(true);
              else void disableProxy();
            }}
          />
        }
      >
        {proxyEnabled && (
          <div className="space-y-2">
            <Field label={t.preferences.network.url}>
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="http://proxy.corp:8080"
                className={settingsInput}
              />
            </Field>
            <Field label={t.preferences.network.bypass}>
              <input
                value={noProxy}
                onChange={(e) => setNoProxy(e.target.value)}
                placeholder="localhost, .internal"
                className={settingsInput}
              />
            </Field>
            <Field label={t.preferences.network.username}>
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={t.preferences.network.optional}
                className={settingsInput}
              />
            </Field>
            <Field label={t.preferences.network.password}>
              <div className="flex flex-1 items-center gap-2">
                <input
                  type="password"
                  value={password}
                  disabled={clearPassword}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    clearPassword
                      ? t.preferences.network.passwordWillClear
                      : hasPassword
                        ? t.preferences.network.passwordStored
                        : t.preferences.network.optional
                  }
                  className={settingsInput}
                />
                {hasPassword && !password && (
                  <button
                    type="button"
                    onClick={() => setClearPassword((v) => !v)}
                    className="shrink-0 text-[11px] text-muted hover:text-status-server-error"
                  >
                    {clearPassword ? t.preferences.network.keep : t.preferences.network.clear}
                  </button>
                )}
              </div>
            </Field>
            <div className="pl-[calc(6rem+0.75rem)]">
              <button
                type="button"
                onClick={() => void saveProxy()}
                className="rounded-control bg-accent px-3 py-1 text-xs font-medium text-accent-fg hover:opacity-90"
              >
                {t.preferences.network.saveProxy}
              </button>
            </div>
          </div>
        )}
      </Section>

      <Section
        title={t.preferences.network.customDns}
        description={t.preferences.network.customDnsDescription}
        action={<EnabledToggle checked={dnsEnabled} onChange={toggleDns} />}
      >
        {dnsEnabled && (
          <div className="space-y-1.5">
            <DnsCombobox value={dns} onChange={onDnsChange} />
            {dns.trim() !== '' && !isIpAddress(dns) && (
              <div className="flex items-center gap-1.5 text-[11px] text-status-client-error">
                <WarningCircleIcon className="size-3.5 shrink-0" />
                <span>{t.preferences.network.invalidIp}</span>
              </div>
            )}
          </div>
        )}
      </Section>

      <Section
        title={t.preferences.network.clientCerts}
        description={t.preferences.network.clientCertsDescription}
        action={<AddButton onClick={() => void addCert()} />}
      >
        <div className="space-y-1.5">
          {certs.map((cert, i) => (
            <div key={cert.id || `new-${i}`} className="flex items-center gap-2">
              <input
                value={cert.host}
                onChange={(e) =>
                  setCerts((cs) => cs.map((c, j) => (j === i ? { ...c, host: e.target.value } : c)))
                }
                onBlur={() => void commitCert(i)}
                placeholder="api.example.com"
                className={`${settingsInput} max-w-[220px]`}
              />
              <span
                className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted"
                title={cert.path}
              >
                {fileName(cert.path)}
              </span>
              <RemoveButton onClick={() => void removeCert(i)} />
            </div>
          ))}
          <p className="pt-1 text-[11px] text-subtle">
            {t.preferences.network.pemHint}{' '}
            <code className="font-mono text-muted">
              openssl pkcs12 -in cert.p12 -out cert.pem -nodes
            </code>
          </p>
        </div>
      </Section>

      <Section
        title={t.preferences.network.trustedCa}
        description={t.preferences.network.trustedCaDescription}
        action={<AddButton onClick={() => void addCa()} />}
      >
        {caCerts.length > 0 && (
          <div className="space-y-1.5">
            {caCerts.map((path) => (
              <div key={path} className="flex items-center gap-2">
                <span
                  className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted"
                  title={path}
                >
                  {fileName(path)}
                </span>
                <RemoveButton onClick={() => void saveCa(caCerts.filter((p) => p !== path))} />
              </div>
            ))}
          </div>
        )}
      </Section>
    </TabBody>
  );
}

function EnabledToggle({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  const t = useI18n((s) => s.t);
  return (
    <label className="flex items-center gap-1.5 text-xs text-muted">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {t.common.enabled}
    </label>
  );
}

function AddButton({ onClick }: { onClick: () => void }) {
  const t = useI18n((s) => s.t);
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-control px-2 py-1 text-xs text-muted hover:bg-surface-2 hover:text-fg"
    >
      {t.common.add}
    </button>
  );
}

function RemoveButton({ onClick }: { onClick: () => void }) {
  const t = useI18n((s) => s.t);
  return (
    <button
      type="button"
      onClick={onClick}
      title={t.common.remove}
      className="shrink-0 text-muted hover:text-status-server-error"
    >
      <XIcon className="size-3.5" />
    </button>
  );
}
