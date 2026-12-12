import { useState } from 'react';
import { Layers, ArrowRight } from 'lucide-react';
import { motion } from 'motion/react';
import { signInWithGoogle } from '../lib/firebase';

export function LoginGate() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async () => {
    setLoading(true);
    setError(null);
    try {
      await signInWithGoogle();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Google Sign-In failed. Please try again.';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-obsidian-grid flex items-center justify-center px-4 py-8">
      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
        className="w-full max-w-sm"
      >
        <div className="surface-3d rounded-2xl p-6 text-center">
          <div className="cube-badge-3d w-10 h-10 rounded-xl flex items-center justify-center mx-auto mb-3.5">
            <Layers className="w-5 h-5 text-white" />
          </div>
          <h1 className="text-xl font-bold tracking-tight text-white">Fizain Metadata</h1>
          <p className="text-xs text-zinc-400 mt-1 mb-6">
            Free AI metadata extractor &amp; multi-platform CSV exporter.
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
