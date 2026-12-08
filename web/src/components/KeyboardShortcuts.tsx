import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import Modal from '@cloudscape-design/components/modal';
import Table from '@cloudscape-design/components/table';

const GOTO: Record<string, [string, string]> = {
  o: ['/', 'Overview'],
  l: ['/calls', 'Request log'],
  r: ['/readiness', 'Readiness'],
  u: ['/usage', 'Usage & cost'],
  s: ['/services', 'Services'],
  e: ['/explorer', 'API explorer'],
  i: ['/instances', 'Emulators'],
};

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || Boolean(el.closest('.ace_editor'));
}

/** Global shortcuts: "g" then a letter to navigate, "/" to focus the page filter, "?" for help. */
export function KeyboardShortcuts({ open, onClose, onOpen }: { open: boolean; onClose(): void; onOpen(): void }) {
  const navigate = useNavigate();
  const pendingG = useRef<number>(0);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (e.key === '?') { e.preventDefault(); onOpen(); return; }
      if (e.key === '/') {
        const input = document.querySelector<HTMLInputElement>('[data-shortcut-filter] input, main input[type="search"]');
        if (input) { e.preventDefault(); input.focus(); }
        return;
      }
      if (e.key === 'g') { pendingG.current = Date.now(); return; }
      if (Date.now() - pendingG.current < 1200 && GOTO[e.key]) {
        e.preventDefault();
        pendingG.current = 0;
        navigate(GOTO[e.key][0]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, onOpen]);

  const rows = [
    { keys: '?', action: 'Show this help' },
    { keys: '/', action: 'Focus the filter on the current page' },
    ...Object.entries(GOTO).map(([k, [, label]]) => ({ keys: `g then ${k}`, action: `Go to ${label}` })),
    { keys: 'j / k', action: 'Request log: select next / previous call' },
    { keys: 'Esc', action: 'Close panels and dialogs' },
  ];
  return (
    <Modal visible={open} onDismiss={onClose} header="Keyboard shortcuts">
      <Table
        variant="embedded"
        items={rows}
        columnDefinitions={[
          { id: 'keys', header: 'Keys', cell: (r) => <kbd>{r.keys}</kbd>, width: 140 },
          { id: 'action', header: 'Action', cell: (r) => r.action },
        ]}
      />
    </Modal>
  );
}
