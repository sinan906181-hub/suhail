import { useState } from 'react';
import { Check, Palette, Send } from 'lucide-react';
import { getContrastTextColor, THEME_PRESETS } from '../../lib/theme';
import type { AppSettings, ThemeMode, ThemePresetKey } from '../../types';
import { BrandLogo } from '../Avatar';

interface AdminAppearanceTabProps {
  settings: AppSettings;
  onSave: (patch: Partial<AppSettings>) => Promise<void>;
}

export function AdminAppearanceTab({ settings, onSave }: AdminAppearanceTabProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  function applyPreset(presetKey: Exclude<ThemePresetKey, 'custom'>) {
    const preset = THEME_PRESETS.find((p) => p.key === presetKey);
    if (!preset) return;
    setDraft((prev) => ({
      ...prev,
      themePreset: preset.key,
      themeMode: preset.themeMode,
      primaryColor: preset.primaryColor,
      secondaryColor: preset.secondaryColor,
      backgroundColor: preset.backgroundColor,
      chatBubbleColor: preset.chatBubbleColor,
      accentColor: preset.accentColor,
      buttonColor: preset.buttonColor,
      sidebarColor: preset.sidebarColor,
    }));
  }

  function updateColor(
    field: keyof Pick<
      AppSettings,
      | 'primaryColor'
      | 'secondaryColor'
      | 'backgroundColor'
      | 'chatBubbleColor'
      | 'accentColor'
      | 'buttonColor'
      | 'sidebarColor'
    >,
    value: string
  ) {
    setDraft((prev) => ({
      ...prev,
      themePreset: 'custom',
      [field]: value,
    }));
  }

  async function handleSave() {
    setSaving(true);
    setSavedNotice(false);
    try {
      await onSave({
        themePreset: draft.themePreset,
        themeMode: draft.themeMode,
        primaryColor: draft.primaryColor,
        secondaryColor: draft.secondaryColor,
        backgroundColor: draft.backgroundColor,
        chatBubbleColor: draft.chatBubbleColor,
        accentColor: draft.accentColor,
        buttonColor: draft.buttonColor,
        sidebarColor: draft.sidebarColor,
      });
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 3000);
    } finally {
      setSaving(false);
    }
  }

  const isDarkPreview = draft.themeMode === 'dark';
  const bubbleText = getContrastTextColor(draft.chatBubbleColor);
  const buttonText = getContrastTextColor(draft.buttonColor);
  const sidebarText = getContrastTextColor(draft.sidebarColor);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            Appearance & Theme Studio
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Customize colors across the entire classroom platform with instant live preview.
          </p>
        </div>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          style={{
            backgroundColor: draft.buttonColor,
            color: buttonText,
          }}
          className="h-10 px-5 rounded-xl text-xs font-semibold inline-flex items-center gap-2 hover:opacity-95 disabled:opacity-60 cursor-pointer shrink-0"
        >
          <Palette className="w-4 h-4" />
          <span>{saving ? 'Applying Theme...' : 'Save Appearance'}</span>
        </button>
      </div>

      {savedNotice && (
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 text-sm text-emerald-800 dark:text-emerald-200">
          Theme applied across all active classroom sessions.
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Controls Column */}
        <div className="xl:col-span-7 space-y-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-3">
              Theme Presets
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {THEME_PRESETS.map((preset) => {
                const selected = draft.themePreset === preset.key;
                return (
                  <button
                    key={preset.key}
                    type="button"
                    onClick={() => applyPreset(preset.key)}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      selected
                        ? 'border-blue-500 ring-2 ring-blue-500/20 bg-slate-50 dark:bg-slate-800/80'
                        : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <div className="flex items-center gap-1">
                        <span
                          className="w-4 h-4 rounded-full border border-black/10"
                          style={{ backgroundColor: preset.primaryColor }}
                        />
                        <span
                          className="w-4 h-4 rounded-full border border-black/10"
                          style={{ backgroundColor: preset.backgroundColor }}
                        />
                      </div>
                      {selected && <Check className="w-3.5 h-3.5 text-blue-600" />}
                    </div>
                    <p className="text-xs font-semibold text-slate-900 dark:text-white">
                      {preset.label}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-3">
              Surface Mode
            </h3>
            <div className="grid grid-cols-2 gap-2 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl w-fit">
              {(['light', 'dark'] as ThemeMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      themeMode: mode,
                      backgroundColor:
                        mode === 'dark' && prev.backgroundColor === '#F8FAFC'
                          ? '#020617'
                          : mode === 'light' && prev.backgroundColor === '#020617'
                            ? '#F8FAFC'
                            : prev.backgroundColor,
                      sidebarColor:
                        mode === 'dark' && prev.sidebarColor === '#FFFFFF'
                          ? '#0F172A'
                          : mode === 'light' && prev.sidebarColor === '#0F172A'
                            ? '#FFFFFF'
                            : prev.sidebarColor,
                    }))
                  }
                  className={`px-4 py-1.5 rounded-lg text-xs font-semibold capitalize transition-colors cursor-pointer ${
                    draft.themeMode === mode
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {mode} Mode
                </button>
              ))}
            </div>
          </div>

          <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-3">
              Custom Colors
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {(
                [
                  { key: 'primaryColor', label: 'Primary Color' },
                  { key: 'secondaryColor', label: 'Secondary Surface' },
                  { key: 'backgroundColor', label: 'Background Color' },
                  { key: 'sidebarColor', label: 'Sidebar Color' },
                  { key: 'chatBubbleColor', label: 'Chat Bubble Color' },
                  { key: 'accentColor', label: 'Accent Color' },
                  { key: 'buttonColor', label: 'Button Color' },
                ] as const
              ).map(({ key, label }) => (
                <div
                  key={key}
                  className="flex items-center justify-between gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40"
                >
                  <div>
                    <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      {label}
                    </p>
                    <p className="text-[11px] font-mono-tabular text-slate-500 dark:text-slate-400 uppercase">
                      {draft[key]}
                    </p>
                  </div>
                  <input
                    type="color"
                    value={draft[key]}
                    onChange={(e) => updateColor(key, e.target.value)}
                    aria-label={label}
                    className="w-10 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent cursor-pointer"
                  />
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Live Preview Column */}
        <div className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Live Classroom Preview
            </h3>
            <span className="text-xs text-slate-500 dark:text-slate-400 capitalize">
              {draft.themePreset} · {draft.themeMode}
            </span>
          </div>

          <div
            className={`rounded-2xl border overflow-hidden transition-colors flex ${
              isDarkPreview ? 'border-slate-800 text-slate-100' : 'border-slate-200 text-slate-900'
            }`}
            style={{ backgroundColor: draft.backgroundColor }}
          >
            {/* Preview Sidebar */}
            <div
              className={`w-28 shrink-0 border-r p-2.5 flex flex-col gap-2 ${
                isDarkPreview ? 'border-slate-800' : 'border-slate-200'
              }`}
              style={{ backgroundColor: draft.sidebarColor, color: sidebarText }}
            >
              <div className="flex items-center gap-1.5">
                <BrandLogo src={settings.appLogo} name={settings.appName} size="sm" />
                <span className="text-[10px] font-bold truncate">{settings.appName}</span>
              </div>
              <div
                className="px-2 py-1.5 rounded-lg text-[10px] font-semibold truncate"
                style={{
                  backgroundColor: draft.secondaryColor,
                  color: isDarkPreview ? '#E2E8F0' : '#0F172A',
                }}
              >
                {settings.groupName}
              </div>
              <div className="px-2 py-1 text-[10px] opacity-70 truncate">Maya Patel</div>
              <div className="px-2 py-1 text-[10px] opacity-70 truncate">Liam Chen</div>
            </div>

            {/* Preview Main Chat */}
            <div className="flex-1 min-w-0 flex flex-col">
              <div
                className={`px-3.5 py-2.5 border-b flex items-center justify-between ${
                  isDarkPreview ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
                }`}
              >
                <div className="min-w-0">
                  <p className="text-xs font-bold truncate">{settings.groupName}</p>
                  <p className="text-[10px] opacity-60 truncate">{settings.className}</p>
                </div>
                <span
                  className="px-2 py-0.5 rounded-full text-[10px] font-semibold text-white shrink-0"
                  style={{ backgroundColor: draft.accentColor }}
                >
                  2 unread
                </span>
              </div>

              <div className="p-3.5 space-y-2.5 flex-1">
                <div className="flex justify-start">
                  <div
                    className={`max-w-[82%] px-3 py-2 rounded-2xl rounded-bl-sm text-xs border ${
                      isDarkPreview
                        ? 'bg-slate-900 border-slate-800 text-slate-100'
                        : 'bg-white border-slate-200 text-slate-800'
                    }`}
                  >
                    Hey! Did you finish the science lab notes?
                    <div className="mt-1 text-[10px] opacity-50 tabular-nums">10:14 AM</div>
                  </div>
                </div>

                <div className="flex justify-end">
                  <div
                    className="max-w-[82%] px-3 py-2 rounded-2xl rounded-br-sm text-xs"
                    style={{ backgroundColor: draft.chatBubbleColor, color: bubbleText }}
                  >
                    Yes! Uploading the summary right now.
                    <div className="mt-1 text-[10px] opacity-80 tabular-nums">10:15 AM</div>
                  </div>
                </div>
              </div>

              <div
                className={`px-3 py-2 border-t flex items-center gap-2 ${
                  isDarkPreview ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
                }`}
              >
                <div
                  className={`flex-1 h-8 px-2.5 rounded-xl text-[11px] flex items-center opacity-60 border ${
                    isDarkPreview ? 'bg-slate-800 border-slate-700' : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  Type a message...
                </div>
                <button
                  type="button"
                  style={{ backgroundColor: draft.buttonColor, color: buttonText }}
                  className="h-8 px-3 rounded-xl text-[11px] font-semibold inline-flex items-center gap-1"
                >
                  <Send className="w-3 h-3" />
                  <span>Send</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
