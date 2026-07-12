import { useEffect, useState } from 'react';
import { cn } from '@/design-system/cn';
import type { OauthConfig, OauthStatus, Vault } from '@/ipc';
import { commands, unwrap } from '@/ipc';
import { useToast } from '@/stores/toast';
import { useVaults } from '@/stores/vaults';

// Vault developer mode: OAuth2 provider config. Tokens are acquired here per
// variant and stored in the keychain (Rust-side); the matrix shows the token
// key as an ordinary secret. See docs/design/auth.md.

const BLANK: OauthConfig = {
  flow: 'authorizationCode',
  authUrl: '',
  tokenUrl: '',
  clientId: '',
  scopes: [],
  tokenKey: 'token',
  clientSecretKey: null,
  redirectPort: null,
  params: null,
};

export function OauthView({
  vaultPath,
  vault,
  onChange,
}: {
  vaultPath: string;
  vault: Vault;
  onChange: (vault: Vault) => void;
}) {
  const config = vault.oauth ?? null;
  const patch = (next: Partial<OauthConfig>) =>
    onChange({ ...vault, oauth: { ...(config ?? BLANK), ...next } });

  if (!config) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
        <p className="max-w-md text-xs text-muted">
          Configure an OAuth2 provider to fetch tokens per environment. Tokens are stored in the
          keychain and fill a vault key your requests reference.
        </p>
        <button
          type="button"
          onClick={() => onChange({ ...vault, oauth: BLANK })}
          className="rounded-control bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg transition-opacity hover:opacity-90"
        >
          Configure OAuth2
        </button>
      </div>
    );
  }

  const isAuthCode = config.flow === 'authorizationCode';

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <Field label="Flow">
        <div className="flex gap-1">
          {(
            [
              ['authorizationCode', 'Authorization Code'],
              ['clientCredentials', 'Client Credentials'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => patch({ flow: value })}
              className={cn(
                'rounded-control px-2.5 py-1 text-[11px] transition-colors',
                config.flow === value
                  ? 'bg-accent-soft text-accent'
                  : 'text-muted hover:bg-surface-2 hover:text-fg',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </Field>

      {isAuthCode && (
        <Field label="Authorization URL">
          <Text
            value={config.authUrl ?? ''}
            onChange={(authUrl) => patch({ authUrl })}
            placeholder="https://auth.example.com/authorize"
          />
        </Field>
      )}
      <Field label="Token URL">
        <Text
          value={config.tokenUrl}
          onChange={(tokenUrl) => patch({ tokenUrl })}
          placeholder="https://auth.example.com/oauth/token"
        />
      </Field>
      <Field label="Client ID">
        <Text
          value={config.clientId ?? ''}
          onChange={(clientId) => patch({ clientId })}
          placeholder="client id"
        />
      </Field>
      <Field label="Scopes" hint="space-separated">
        <Text
          value={(config.scopes ?? []).join(' ')}
          onChange={(text) => patch({ scopes: text.split(/\s+/).filter(Boolean) })}
          placeholder="read write"
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Token key" hint="requests use {{…}}">
          <Text
            value={config.tokenKey ?? 'token'}
            onChange={(tokenKey) => patch({ tokenKey })}
            placeholder="token"
            mono
          />
        </Field>
        <Field label="Client secret key" hint="vault secret, optional">
          <Text
            value={config.clientSecretKey ?? ''}
            onChange={(v) => patch({ clientSecretKey: v || null })}
            placeholder="clientSecret"
            mono
          />
        </Field>
      </div>
      {isAuthCode && (
        <Field label="Redirect port" hint="fixed only if the provider requires it">
          <Text
            value={config.redirectPort != null ? String(config.redirectPort) : ''}
            onChange={(v) => {
              const n = Number(v.trim());
              patch({
                redirectPort: v.trim() && Number.isInteger(n) && n > 0 && n < 65536 ? n : null,
              });
            }}
            placeholder="random"
            mono
          />
        </Field>
      )}

      <TokenStatus vaultPath={vaultPath} vault={vault} flow={config.flow} />
    </div>
  );
}

/** Per-variant token status + Get token / Sign out, for the active variant. */
function TokenStatus({
  vaultPath,
  vault,
  flow,
}: {
  vaultPath: string;
  vault: Vault;
  flow: string;
}) {
  const activeVariantId = useVaults((s) => s.activeVariantId);
  const activeVaultPath = useVaults((s) => s.activeVaultPath);
  // The token is variant-scoped; act on the active variant, else the default.
  const variantId =
    (activeVaultPath === vaultPath ? activeVariantId : null) ??
    vault.variants.find((v) => v.isDefault)?.id ??
    vault.variants[0]?.id ??
    null;
  const variantName = vault.variants.find((v) => v.id === variantId)?.name ?? '—';

  const [status, setStatus] = useState<OauthStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () => {
    if (!variantId) return;
    void commands.oauthStatus(vaultPath, variantId).then((r) => {
      if (r.status === 'ok') setStatus(r.data);
    });
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh on variant/vault change
  useEffect(refresh, [vaultPath, variantId]);

  const getToken = async () => {
    if (!variantId) return;
    setBusy(true);
    try {
      unwrap(await commands.oauthBegin(vaultPath, variantId));
      useToast.getState().show({ message: `Signed in · ${variantName}` });
    } catch (e) {
      useToast.getState().show({ message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
      refresh();
    }
  };

  const signOut = async () => {
    if (!variantId) return;
    await commands.oauthClear(vaultPath, variantId);
    refresh();
  };

  const label =
    status?.state === 'valid'
      ? status.expiresAt
        ? `Signed in · expires ${new Date(status.expiresAt).toLocaleTimeString()}`
        : 'Signed in'
      : status?.state === 'expired'
        ? 'Expired, refreshes on next send'
        : 'Not signed in';

  return (
    <div className="mt-1 flex items-center gap-3 border-t border-border pt-4">
      <div className="flex min-w-0 flex-col">
        <span className="text-xs font-medium text-fg">{variantName}</span>
        <span className="text-[11px] text-subtle">{label}</span>
      </div>
      <div className="ml-auto flex items-center gap-2">
        {status?.state && status.state !== 'none' && (
          <button
            type="button"
            onClick={() => void signOut()}
            className="rounded-control px-2.5 py-1 text-xs text-muted hover:bg-surface-2 hover:text-fg"
          >
            Sign out
          </button>
        )}
        {busy && flow === 'authorizationCode' ? (
          <button
            type="button"
            onClick={() => void commands.oauthCancel()}
            className="rounded-control border border-border bg-surface-2 px-3 py-1 text-xs font-medium text-fg hover:border-border-strong"
          >
            Cancel
          </button>
        ) : (
          <button
            type="button"
            disabled={busy || !variantId}
            onClick={() => void getToken()}
            className="rounded-control bg-accent px-3 py-1 text-xs font-semibold text-accent-fg transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {busy ? 'Waiting…' : 'Get token'}
          </button>
        )}
      </div>
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="flex items-baseline gap-2 text-[11px] font-medium text-subtle">
        {label}
        {hint && <span className="font-normal text-subtle/70">{hint}</span>}
      </span>
      {children}
    </div>
  );
}

function Text({
  value,
  onChange,
  placeholder,
  mono,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  mono?: boolean;
}) {
  return (
    <input
      value={value}
      spellCheck={false}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        'w-full rounded-control border border-border bg-surface-2 px-3 py-2 text-[12.5px] text-fg placeholder:text-subtle focus-visible:border-accent',
        mono && 'font-mono',
      )}
    />
  );
}
