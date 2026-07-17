// Public DNS presets for the resolver combobox. Each carries a small brand mark
// so the dropdown reads at a glance. These are simple inline SVGs (not from the
// icon set, which is Solar UI iconography, not brand logos) kept deliberately
// compact — the adjacent label carries the exact name.

type LogoProps = { className?: string };

export function CloudflareLogo({ className }: LogoProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <title>Cloudflare</title>
      <path
        fill="#F6821F"
        d="M6.2 18a4 4 0 0 1-.5-7.97A5 5 0 0 1 15 9.1 3.5 3.5 0 1 1 16 18H6.2z"
      />
    </svg>
  );
}

export function GoogleLogo({ className }: LogoProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <title>Google</title>
      <path
        fill="#4285F4"
        d="M23.06 12.25c0-.85-.08-1.67-.22-2.45H12v4.64h6.2a5.3 5.3 0 0 1-2.3 3.48v2.9h3.72c2.18-2 3.44-4.96 3.44-8.57z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.1 0 5.7-1.03 7.6-2.78l-3.72-2.9c-1.03.7-2.35 1.1-3.88 1.1-2.98 0-5.5-2-6.4-4.72H1.76v2.98A11.5 11.5 0 0 0 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.6 14.7a6.9 6.9 0 0 1 0-4.4V7.32H1.76a11.5 11.5 0 0 0 0 9.36l3.84-2.98z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.68 0 3.2.58 4.4 1.72l3.3-3.3C17.7 1.9 15.1.9 12 .9A11.5 11.5 0 0 0 1.76 7.32l3.84 2.98C6.5 7.38 9.02 5.38 12 5.38z"
      />
    </svg>
  );
}

export function Quad9Logo({ className }: LogoProps) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <title>Quad9</title>
      <circle cx="12" cy="12" r="11" fill="#5EB6AC" />
      <text
        x="12"
        y="16.5"
        textAnchor="middle"
        fontSize="13"
        fontWeight="700"
        fontFamily="sans-serif"
        fill="#fff"
      >
        9
      </text>
    </svg>
  );
}

export type DnsPreset = {
  name: string;
  ip: string;
  Logo: (props: LogoProps) => React.ReactElement;
};

export const DNS_PRESETS: DnsPreset[] = [
  { name: 'Cloudflare', ip: '1.1.1.1', Logo: CloudflareLogo },
  { name: 'Google', ip: '8.8.8.8', Logo: GoogleLogo },
  { name: 'Quad9', ip: '9.9.9.9', Logo: Quad9Logo },
];

/** The preset matching a server IP, if any (so a typed/known IP shows its mark). */
export function presetForIp(ip: string): DnsPreset | undefined {
  const v = ip.trim();
  return DNS_PRESETS.find((p) => p.ip === v);
}

/** A permissive IPv4/IPv6 check for the inline validity hint. */
export function isIpAddress(value: string): boolean {
  const v = value.trim();
  if (!v) return false;
  if (v.includes(':')) return /^[0-9a-fA-F:]+$/.test(v) && (v.match(/:/g)?.length ?? 0) >= 2;
  const m = v.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  return !!m && m.slice(1, 5).every((o) => Number(o) <= 255);
}
