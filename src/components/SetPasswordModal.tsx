import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertCircle, Eye, EyeOff, KeyRound, Loader2, Lock, X } from 'lucide-react';
import type { TranslationDict } from '../i18n';

interface SetPasswordModalProps {
  open: boolean;
  email: string;
  t: TranslationDict;
  onClose: () => void;
  onSavePassword: (newPassword: string) => Promise<{ ok: boolean; error?: string }>;
}

export const SetPasswordModal: React.FC<SetPasswordModalProps> = ({
  open,
  email,
  t,
  onClose,
  onSavePassword,
}) => {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setNewPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setError(null);
  }, [open]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);

    if (newPassword.length < 6) {
      setError(t.passwordTooShortError);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t.passwordMismatchError);
      return;
    }

    setSaving(true);
    const res = await onSavePassword(newPassword);
    setSaving(false);
    if (res.ok) {
      onClose();
    } else {
      setError(res.error || t.passwordUpdateFailed);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
          onClick={onClose}
        >
          <motion.div
            initial={{ y: 32, opacity: 0, scale: 0.96 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 24, opacity: 0, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 400, damping: 32, mass: 0.82 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl backdrop-blur-2xl backdrop-saturate-150 bg-white/80 dark:bg-zinc-950/75 border border-black/15 dark:border-white/20 p-6 neon-white-box max-h-[90dvh] overflow-y-auto"
          >
            <div className="w-10 h-1 rounded-full bg-black/20 dark:bg-white/25 mx-auto mb-4 sm:hidden" />

            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-black dark:text-white">
                  <KeyRound className="w-5 h-5 shrink-0" />
                  <h2 className="text-xl font-bold tracking-tight">{t.setPasswordModalTitle}</h2>
                </div>
                <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1.5 leading-relaxed">
                  {t.setPasswordModalSubtitle}
                </p>
                {email && (
                  <p className="text-xs font-mono text-zinc-700 dark:text-zinc-300 mt-1 truncate" dir="ltr">
                    {email}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label={t.close}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-500 hover:text-black dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 transition-colors shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="mt-5 space-y-3.5">
              <label className="block">
                <span className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                  {t.newPasswordLabel}
                </span>
                <div className="relative group">
                  <Lock className="w-4 h-4 text-zinc-400 group-focus-within:text-black dark:group-focus-within:text-white absolute top-1/2 -translate-y-1/2 start-3.5 transition-colors" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    dir="ltr"
                    autoFocus
                    autoComplete="new-password"
                    required
                    minLength={6}
                    maxLength={128}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    disabled={saving}
                    className="w-full min-h-[48px] ps-10 pe-11 rounded-xl bg-white/70 dark:bg-zinc-900/70 border border-black/15 dark:border-white/20 text-sm text-black dark:text-white focus:outline-none focus:border-black dark:focus:border-white focus:ring-2 focus:ring-black/10 dark:focus:ring-white/10 transition-all duration-150 placeholder:text-zinc-400 dark:placeholder:text-zinc-500"
                    placeholder="••••••"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="w-9 h-9 rounded-lg flex items-center justify-center text-zinc-400 hover:text-black dark:hover:text-white absolute top-1/2 -translate-y-1/2 end-1.5 transition-colors"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </label>

              <label className="block">
                <span className="block text-xs font-medium text-zinc-600 dark:text-zinc-400 mb-1.5">
                  {t.confirmPasswordLabel}
                </span>
                <div className="relative group">
                  <Lock className="w-4 h-4 text-zinc-400 group-focus-within:text-black dark:group-focus-within:text-white absolute top-1/2 -translate-y-1/2 start-3.5 transition-colors" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    dir="ltr"
                    autoComplete="new-password"
                    required
                    minLength={6}
                    maxLength={128}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    disabled={saving}
                    className="w-full min-h-[48px] ps-10 pe-3.5 rounded-xl bg-white/70 dark:bg-zinc-900/70 border border-black/15 dark:border-white/20 text-sm text-black dark:text-white focus:outline-none focus:border-black dark:focus:border-white focus:ring-2 focus:ring-black/10 dark:focus:ring-white/10 transition-all duration-150 placeholder:text-zinc-400 dark:placeholder:text-zinc-500"
                    placeholder="••••••"
                  />
                </div>
              </label>

              {error && (
                <p className="text-xs text-red-600 dark:text-red-400 font-medium pt-0.5 flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{error}</span>
                </p>
              )}

              <button
                type="submit"
                disabled={saving}
                className="w-full min-h-[48px] mt-1 rounded-xl bg-black text-white dark:bg-white dark:text-black font-semibold text-sm flex items-center justify-center gap-2 hover:opacity-90 active:scale-[0.98] transition disabled:opacity-50 shadow-sm cursor-pointer"
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{t.savePasswordBtn}</span>
              </button>
            </form>

            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="w-full min-h-[44px] mt-3 text-sm font-medium text-zinc-500 hover:text-black dark:hover:text-white transition-colors cursor-pointer"
            >
              {t.skipForNowBtn}
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
