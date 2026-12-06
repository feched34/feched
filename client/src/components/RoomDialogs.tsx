import { useState, type FormEvent } from 'react';
import { Lock, X } from 'lucide-react';

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/60" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="gc-panel w-full max-w-sm p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <h2 className="gc-panel-title"><Lock size={14} aria-hidden="true" /> {title}</h2>
          <button type="button" onClick={onClose} aria-label="Kapat" className="text-[#9aa7d0] hover:text-[#e8ecff]"><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Şifreli odaya girerken şifre sorar. */
export function PasswordPrompt({ room, error, onSubmit, onClose }: {
  room: string;
  error: string | null;
  onSubmit: (password: string) => void;
  onClose: () => void;
}) {
  const [password, setPassword] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (password) onSubmit(password);
  };
  return (
    <Dialog title="Şifreli oda" onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <p className="text-sm text-[#9aa7d0]"><span className="text-[#e8ecff] font-medium">{room}</span> odasına girmek için şifreyi yaz.</p>
        <input
          type="password"
          autoFocus
          maxLength={64}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Oda şifresi"
          className="gc-input"
          autoComplete="off"
        />
        {error && <p className="text-xs text-red-300" role="alert">{error}</p>}
        <button type="submit" className="gc-primary py-2.5" disabled={!password}>Gir</button>
      </form>
    </Dialog>
  );
}

/** Oda sahibinin şifre ayarı. */
export function RoomSettings({ hasPassword, onSave, onClose }: {
  hasPassword: boolean;
  onSave: (password: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (value: string | null) => {
    setBusy(true);
    await onSave(value);
    setBusy(false);
    onClose();
  };
  return (
    <Dialog title="Oda ayarları" onClose={onClose}>
      <form
        onSubmit={(e) => { e.preventDefault(); if (password.length >= 4) void save(password); }}
        className="flex flex-col gap-3"
      >
        <p className="text-sm text-[#9aa7d0]">
          {hasPassword ? 'Bu oda şifreli. Yeni şifre yazabilir ya da şifreyi kaldırabilirsin.' : 'Şifre koyarsan odaya yalnızca şifreyi bilenler girebilir.'}
        </p>
        <input
          type="password"
          maxLength={64}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Yeni şifre (en az 4 karakter)"
          className="gc-input"
          autoComplete="new-password"
        />
        <button type="submit" className="gc-primary py-2.5" disabled={busy || password.length < 4}>
          {hasPassword ? 'Şifreyi değiştir' : 'Şifre koy'}
        </button>
        {hasPassword && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void save(null)}
            className="py-2 rounded-xl text-sm text-red-300 border border-[#262c47] hover:bg-red-500/10"
          >
            Şifreyi kaldır
          </button>
        )}
        <p className="text-[11px] text-[#9aa7d0]">Şifre değişince odadaki kimse atılmaz; yeni girişlerde sorulur.</p>
      </form>
    </Dialog>
  );
}
