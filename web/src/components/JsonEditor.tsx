import { useEffect, useState } from 'react';
import CodeEditor, { type CodeEditorProps } from '@cloudscape-design/components/code-editor';
import { useLocalStorage } from '../lib/hooks';

type Ace = NonNullable<CodeEditorProps['ace']>;
let acePromise: Promise<Ace> | undefined;

/** Loads Ace on demand (keeps it out of the main bundle) with JSON and YAML modes; workers are disabled for the strict CSP. */
export function loadAce(): Promise<Ace> {
  acePromise ??= (async () => {
    const mod = await import('ace-builds');
    const ace = (mod as { default?: unknown }).default ?? mod;
    // Ace's mode and theme files register themselves on the global `ace`.
    (window as unknown as { ace: unknown }).ace = ace;
    await Promise.all([
      import('ace-builds/src-noconflict/mode-json'),
      import('ace-builds/src-noconflict/mode-yaml'),
      import('ace-builds/src-noconflict/theme-cloud_editor'),
      import('ace-builds/src-noconflict/theme-cloud_editor_dark'),
      import('ace-builds/src-noconflict/ext-language_tools'),
    ]);
    (ace as { config: { set(key: string, value: unknown): void } }).config.set('useWorker', false);
    return ace as unknown as Ace;
  })();
  return acePromise;
}

const I18N: CodeEditorProps.I18nStrings = {
  loadingState: 'Loading editor',
  errorState: 'The editor failed to load.',
  errorStateRecovery: 'Retry',
  editorGroupAriaLabel: 'JSON editor',
  statusBarGroupAriaLabel: 'Status bar',
  cursorPosition: (row, column) => `Ln ${row}, Col ${column}`,
  errorsTab: 'Errors',
  warningsTab: 'Warnings',
  preferencesButtonAriaLabel: 'Editor preferences',
  paneCloseButtonAriaLabel: 'Close',
  preferencesModalHeader: 'Editor preferences',
  preferencesModalCancel: 'Cancel',
  preferencesModalConfirm: 'Confirm',
  preferencesModalWrapLines: 'Wrap lines',
  preferencesModalTheme: 'Theme',
  preferencesModalLightThemes: 'Light themes',
  preferencesModalDarkThemes: 'Dark themes',
};

export function parseJsonObject(text: string): { value?: Record<string, unknown>; error?: string } {
  if (!text.trim()) return { value: {} };
  try {
    const v = JSON.parse(text) as unknown;
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return { error: 'Input must be a JSON object, like {"Key": "value"}.' };
    return { value: v as Record<string, unknown> };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export function JsonEditor({ value, onChange, height = 260, ariaLabel = 'JSON input', onRun }: { value: string; onChange(v: string): void; height?: number; ariaLabel?: string; onRun?(): void }) {
  const [ace, setAce] = useState<Ace>();
  const [failed, setFailed] = useState(false);
  const [prefs, setPrefs] = useLocalStorage<CodeEditorProps.Preferences>('emulator-console.editor', { wrapLines: true, theme: 'cloud_editor' });
  const [size, setSize] = useState(height);
  useEffect(() => {
    let alive = true;
    loadAce().then((a) => alive && setAce(a)).catch(() => alive && setFailed(true));
    return () => { alive = false; };
  }, []);
  return (
    <div
      onKeyDown={(e) => {
        if (onRun && (e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); onRun(); }
      }}
    >
      <CodeEditor
        ace={ace}
        loading={!ace && !failed}
        onRecoveryClick={() => { acePromise = undefined; setFailed(false); loadAce().then(setAce).catch(() => setFailed(true)); }}
        language="json"
        value={value}
        onDelayedChange={(e) => onChange(e.detail.value)}
        preferences={prefs}
        onPreferencesChange={(e) => setPrefs(e.detail)}
        editorContentHeight={size}
        onEditorContentResize={(e) => setSize(e.detail.height)}
        i18nStrings={I18N}
        themes={{ light: ['cloud_editor'], dark: ['cloud_editor_dark'] }}
        ariaLabel={ariaLabel}
      />
    </div>
  );
}
