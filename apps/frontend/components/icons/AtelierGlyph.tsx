import type { CSSProperties } from 'react';

export type AtelierGlyphName =
  | 'prism'
  | 'compliance'
  | 'fingerprint'
  | 'cloud-sync'
  | 'modeling'
  | 'kmeans'
  | 'sampling'
  | 'ipa'
  | 'questionnaire'
  | 'editorial'
  | 'silicon'
  | 'arrow-right'
  | 'arrow-up-right';

export function AtelierGlyph({
  name,
  size = 18,
  variant = 'duotone',
}: {
  name: AtelierGlyphName;
  size?: number;
  variant?: 'outline' | 'duotone' | 'tile';
}) {
  const tint = variant === 'outline' ? 'none' : 'var(--evix-icon-teal-fill, rgba(0, 121, 111, 0.14))';
  const gold = variant === 'outline' ? 'currentColor' : 'var(--evix-icon-gold, #c4933f)';
  const sw = size <= 15 ? 1.6 : 1.52;

  const svg = (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={sw}
      strokeLinecap="round"
      strokeLinejoin="round"
      shapeRendering="geometricPrecision"
      aria-hidden="true"
      style={{ display: 'block', flexShrink: 0 }}
    >
      {name === 'prism' && (
        <>
          <polygon points="12 2.8 20.4 17.6 3.6 17.6" fill={tint} stroke="none" />
          <polygon points="12 2.8 20.4 17.6 3.6 17.6" />
          <path d="M12 2.8v14.8M7.6 13.4h8.8" strokeOpacity={0.78} />
          <circle cx="12" cy="13.4" r="1.4" fill={gold} stroke="none" />
        </>
      )}
      {name === 'compliance' && (
        <>
          <path d="M12 3L5 6v5.2c0 4.8 3.1 8.2 7 9.6 3.9-1.4 7-4.8 7-9.6V6l-7-3z" fill={tint} stroke="none" />
          <path d="M12 3L5 6v5.2c0 4.8 3.1 8.2 7 9.6 3.9-1.4 7-4.8 7-9.6V6l-7-3z" />
          <path d="M8.8 11.9l2.2 2.2 4.4-4.5" stroke={gold} strokeWidth={1.75} />
        </>
      )}
      {name === 'fingerprint' && (
        <>
          <circle cx="12" cy="12" r="8" fill={tint} stroke="none" />
          <path d="M7.5 11.8a4.5 4.5 0 0 1 9 0c0 2.6-.7 4.9-1.9 6.5" />
          <path d="M10 11.8a2 2 0 0 1 4 0c0 2.1-.6 4-1.5 5.4" stroke={gold} />
          <path d="M5.2 12a6.8 6.8 0 0 1 13.6 0c0 1.9-.4 3.6-1 5" strokeOpacity={0.72} />
        </>
      )}
      {name === 'cloud-sync' && (
        <>
          <path d="M7 18h10.2a3.8 3.8 0 0 0 .5-7.6A5.2 5.2 0 0 0 7.6 8.5 4.2 4.2 0 0 0 7 18z" fill={tint} stroke="none" />
          <path d="M7 18h10.2a3.8 3.8 0 0 0 .5-7.6A5.2 5.2 0 0 0 7.6 8.5 4.2 4.2 0 0 0 7 18z" />
          <path d="M9.8 14l2.2-2.2 2.2 2.2M12 11.8v4.4" stroke={gold} />
        </>
      )}
      {name === 'modeling' && (
        <>
          <rect x="3.5" y="4" width="17" height="16" rx="2.5" fill={tint} stroke="none" />
          <path d="M4.5 19V5.5M4.5 19h15" />
          <path d="M7.5 15.2l3.8-4.2 3.1 2.2 4.6-5.7" stroke={gold} strokeWidth={1.7} />
          <circle cx="19" cy="7.5" r="1.4" fill={gold} stroke="none" />
        </>
      )}
      {name === 'kmeans' && (
        <>
          <circle cx="8" cy="8.5" r="4.2" fill={tint} stroke="none" />
          <circle cx="16.2" cy="15.2" r="4.2" fill={tint} stroke="none" />
          <circle cx="8" cy="8.5" r="4.2" />
          <circle cx="16.2" cy="15.2" r="4.2" />
          <circle cx="8" cy="8.5" r="1.4" fill={gold} stroke="none" />
          <circle cx="16.2" cy="15.2" r="1.4" fill={gold} stroke="none" />
          <circle cx="16.5" cy="7.2" r="2.2" stroke={gold} />
        </>
      )}
      {name === 'sampling' && (
        <>
          <rect x="4" y="4.5" width="16" height="4.2" rx="1.4" fill={tint} stroke="none" />
          <rect x="4" y="10" width="16" height="4.2" rx="1.4" fill={tint} stroke="none" />
          <rect x="4" y="4.5" width="16" height="4.2" rx="1.4" />
          <rect x="4" y="10" width="16" height="4.2" rx="1.4" />
          <rect x="4" y="15.5" width="11" height="4" rx="1.4" />
          <circle cx="18.2" cy="17.5" r="1.8" fill={gold} stroke="none" />
        </>
      )}
      {name === 'ipa' && (
        <>
          <rect x="4" y="4" width="8" height="8" rx="1.2" fill={tint} stroke="none" />
          <rect x="12" y="12" width="8" height="8" rx="1.2" fill={tint} stroke="none" />
          <rect x="4" y="4" width="16" height="16" rx="2" />
          <path d="M12 4v16M4 12h16" strokeOpacity={0.75} />
          <circle cx="8" cy="8" r="1.6" fill={gold} stroke="none" />
          <circle cx="16" cy="16" r="1.6" fill={gold} stroke="none" />
        </>
      )}
      {name === 'questionnaire' && (
        <>
          <rect x="5" y="3.5" width="14" height="17" rx="2.2" fill={tint} stroke="none" />
          <rect x="5" y="3.5" width="14" height="17" rx="2.2" />
          <path d="M8.5 8.5h7M8.5 12.2h7M8.5 16h4.5" />
          <circle cx="15.2" cy="16" r="1.3" fill={gold} stroke="none" />
        </>
      )}
      {name === 'editorial' && (
        <>
          <path d="M5 4h10.5L19 7.5V20H5V4z" fill={tint} stroke="none" />
          <path d="M5 4h10.5L19 7.5V20H5V4z" />
          <path d="M15.5 4v3.5H19" />
          <path d="M8.2 11.4h7.6M8.2 15h5.2" stroke={gold} />
        </>
      )}
      {name === 'silicon' && (
        <>
          <rect x="6.5" y="6.5" width="11" height="11" rx="2.2" fill={tint} stroke="none" />
          <rect x="6.5" y="6.5" width="11" height="11" rx="2.2" />
          <rect x="9.6" y="9.6" width="4.8" height="4.8" rx="1" stroke={gold} />
          <path d="M9 3.5v3M15 3.5v3M9 17.5v3M15 17.5v3M3.5 9h3M3.5 15h3M17.5 9h3M17.5 15h3" />
        </>
      )}
      {name === 'arrow-right' && (
        <path d="M5 12h14M13 6l6 6-6 6" />
      )}
      {name === 'arrow-up-right' && (
        <path d="M7 17L17 7M9 7h8v8" />
      )}
    </svg>
  );

  if (variant === 'tile') {
    const box = Math.max(30, size + 16);
    const tileStyle: CSSProperties = {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: box,
      height: box,
      borderRadius: Math.round(box * 0.28),
      flexShrink: 0,
      color: 'var(--evix-icon-teal, #00796f)',
      background: 'var(--evix-icon-tile-bg, linear-gradient(145deg, rgba(0,121,111,0.12), rgba(196,147,63,0.08)))',
      border: '1px solid var(--evix-icon-tile-border, rgba(0,121,111,0.22))',
      boxShadow: 'var(--evix-icon-tile-shadow, inset 0 1px 0 rgba(255,255,255,0.72), 0 6px 14px -10px rgba(7,26,43,0.28))',
    };
    return (
      <span style={tileStyle} aria-hidden="true">
        {svg}
      </span>
    );
  }

  return svg;
}
