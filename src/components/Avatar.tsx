import { useState } from 'react';
import { MessageSquare } from 'lucide-react';

interface AvatarProps {
  name: string;
  src?: string | null;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  online?: boolean;
  showPresence?: boolean;
}

const SIZE_CLASSES: Record<NonNullable<AvatarProps['size']>, string> = {
  sm: 'w-8 h-8 text-xs',
  md: 'w-10 h-10 text-sm',
  lg: 'w-12 h-12 text-base',
  xl: 'w-20 h-20 text-xl',
};

const PRESENCE_DOT_CLASSES: Record<NonNullable<AvatarProps['size']>, string> = {
  sm: 'w-2.5 h-2.5 border-2',
  md: 'w-3 h-3 border-2',
  lg: 'w-3.5 h-3.5 border-2',
  xl: 'w-4 h-4 border-2',
};

const AVATAR_PALETTES = [
  'bg-blue-600 text-white',
  'bg-indigo-600 text-white',
  'bg-emerald-600 text-white',
  'bg-amber-600 text-white',
  'bg-rose-600 text-white',
  'bg-cyan-600 text-white',
];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'MC';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function getPaletteClass(name: string): string {
  let sum = 0;
  for (let i = 0; i < name.length; i++) {
    sum += name.charCodeAt(i);
  }
  return AVATAR_PALETTES[sum % AVATAR_PALETTES.length];
}

export function Avatar({ name, src, size = 'md', online = false, showPresence = false }: AvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div className="relative inline-flex shrink-0">
      {src && !imgFailed ? (
        <img
          src={src}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className={`${SIZE_CLASSES[size]} rounded-full object-cover border border-slate-200 dark:border-slate-700`}
        />
      ) : (
        <div
          aria-label={name}
          className={`${SIZE_CLASSES[size]} ${getPaletteClass(name)} rounded-full flex items-center justify-center font-display font-semibold select-none`}
        >
          {getInitials(name)}
        </div>
      )}
      {showPresence && (
        <span
          title={online ? 'Online' : 'Offline'}
          className={`absolute bottom-0 right-0 rounded-full border-white dark:border-slate-900 ${
            PRESENCE_DOT_CLASSES[size]
          } ${online ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'}`}
        />
      )}
    </div>
  );
}

interface BrandLogoProps {
  src?: string;
  name?: string;
  size?: 'sm' | 'md' | 'lg';
}

export function BrandLogo({ src, name = 'MAGIC CHAT', size = 'md' }: BrandLogoProps) {
  const [failed, setFailed] = useState(false);
  const dims = size === 'sm' ? 'w-8 h-8 rounded-lg' : size === 'lg' ? 'w-14 h-14 rounded-2xl' : 'w-10 h-10 rounded-xl';

  if (src && !failed) {
    return (
      <img
        src={src}
        alt={`${name} logo`}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`${dims} object-cover border border-slate-200/80 dark:border-slate-700/80 shrink-0 bg-white`}
      />
    );
  }

  return (
    <div
      className={`${dims} flex items-center justify-center shrink-0 text-white shadow-sm`}
      style={{ backgroundColor: 'var(--mc-primary)' }}
    >
      <MessageSquare className={size === 'sm' ? 'w-4 h-4' : size === 'lg' ? 'w-7 h-7' : 'w-5 h-5'} />
    </div>
  );
}
