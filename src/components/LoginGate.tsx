import { useState } from 'react';
import { ArrowRight, X } from 'lucide-react';
import { motion } from 'motion/react';
import { signInWithGoogle } from '../lib/firebase';

interface LoginGateProps {
  onClose: () => void;
  onSuccess?: () => void;
}

export function LoginGate({ onClose, onSuccess }: LoginGateProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async () => {
    setLoading(true);
    setError(null);
    try {
      await signInWithGoogle();
      onSuccess?.();
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Google Sign-In failed. Please try again.';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center px-4 py-8"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
        className="w-full max-w-sm"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="surface-3d rounded-2xl p-6 text-center relative">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="absolute top-3.5 right-3.5 p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/5 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>

          <img
            src="https://pub-0aeedf74b11f495ebe9f5f3387ba9fea.r2.dev/Fezain%20Metadata%20%20Logo-01.svg"
            alt="Fizain Metadata"
            className="w-12 h-12 rounded-xl object-contain mx-auto mb-3.5"
          />
          <h2 className="text-lg font-bold tracking-tight text-white">Sign in to Fizain Metadata</h2>
          <p className="text-xs text-zinc-400 mt-1 mb-5">
            Free unlimited metadata &amp; free EXIF/IPTC/XMP file embedding for thousands of images
            and videos.
          </p>

          {error && (
            <div className="mb-4 rounded-lg bg-red-950/60 border border-red-700/60 px-3 py-2 text-xs text-red-200 text-left">
              {error}
            </div>
          )}

          <button
            type="button"
            onClick={handleLogin}
            disabled={loading}
            className="btn-3d-red w-full py-2.5 px-4 rounded-xl text-sm font-semibold text-white flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-60 whitespace-nowrap"
          >
            <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="currentColor"
                d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27c3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10c5.35 0 9.25-3.67 9.25-9.09c0-1.15-.15-1.81-.15-1.81"
              />
            </svg>
            <span>{loading ? 'Signing in...' : 'Sign in with Google'}</span>
            <ArrowRight className="w-4 h-4 shrink-0" />
          </button>
        </div>
      </motion.div>
    </div>
  );
}
