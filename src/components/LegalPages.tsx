import React from 'react';
import { ArrowLeft, Shield, FileText, ExternalLink, Mail, Clock, Lock, Trash2 } from 'lucide-react';

interface LegalPageProps {
  onBack: () => void;
  onNavigateLegal: (page: 'privacy' | 'terms') => void;
}

const CONTACT_EMAIL = 'fuadahmod174@gmail.com';
const STUDIO_URL = 'https://fizainstudio.pages.dev/';
const APP_URL = 'https://fizainmetadata.pages.dev/';
const LAST_UPDATED = 'December 20, 2026';

export const PrivacyPolicyPage: React.FC<LegalPageProps> = ({ onBack, onNavigateLegal }) => {
  return (
    <article className="surface-3d mx-auto max-w-4xl space-y-6 rounded-2xl p-6 text-zinc-200 sm:p-10">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-5">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-red-400">
            <Shield className="h-4 w-4" />
            Legal &amp; Privacy
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
            Privacy Policy
          </h1>
          <p className="text-xs text-zinc-400">
            Fizain Metadata — a web tool created by{' '}
            <a
              href={STUDIO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-zinc-200 underline decoration-white/30 underline-offset-2 hover:text-white"
            >
              Fizain Studio
            </a>{' '}
            · Last updated: {LAST_UPDATED}
          </p>
        </div>

        <button
          type="button"
          onClick={onBack}
          className="btn-3d inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium text-zinc-200 hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to App
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-white/[0.08] bg-black/30 p-3.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <Trash2 className="h-3.5 w-3.5 text-red-400" />
            Instant Source Cleanup
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
            Uploaded raw images and videos are automatically deleted immediately after your final
            export package is generated.
          </p>
        </div>
        <div className="rounded-xl border border-white/[0.08] bg-black/30 p-3.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <Clock className="h-3.5 w-3.5 text-emerald-400" />
            2-Hour Auto-Delete
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
            Generated ZIP packages stay in temporary cloud storage for 2 hours (or 24 hours for one
            extended file per day) and can be deleted anytime.
          </p>
        </div>
        <div className="rounded-xl border border-white/[0.08] bg-black/30 p-3.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <Lock className="h-3.5 w-3.5 text-amber-400" />
            Google Sign-In Only
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
            We only use your basic Google account identifier to keep your saved sessions private and
            isolated from other users.
          </p>
        </div>
      </div>

      <div className="space-y-5 text-sm leading-relaxed text-zinc-300">
        <section className="space-y-2">
          <h2 className="text-base font-semibold text-white">1. Who We Are</h2>
          <p>
            Fizain Metadata ({APP_URL}) is an online stock media metadata extraction, CSV generation,
            and EXIF/XMP/IPTC embedding tool developed and operated by{' '}
            <a
              href={STUDIO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-red-400 hover:text-red-300"
            >
              Fizain Studio
            </a>
            . This Privacy Policy explains what data we collect, how we use it, how long we retain
            it, and the rights you have regarding your information.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-white">2. Information We Collect</h2>
          <ul className="list-disc space-y-1.5 pl-5 text-zinc-300">
            <li>
              <strong className="text-white">Account Information:</strong> When you sign in with
              Google (via Firebase Authentication), we receive your basic profile details: email
              address, display name, profile photo URL, and unique user ID (UID).
            </li>
            <li>
              <strong className="text-white">Uploaded Media &amp; Generated Exports:</strong> To
              process batches reliably in the background across page refreshes, uploaded images,
              videos, and final generated CSV/ZIP files are stored temporarily in Cloudflare R2
              object storage under a prefix scoped strictly to your user ID.
            </li>
            <li>
              <strong className="text-white">User-Provided AI API Keys:</strong> Any Gemini, OpenAI,
              Groq, OpenRouter, or other provider API keys you enter are stored in your account
              preferences/browser storage so you can run extractions using your own API quota. They
              are transmitted only when needed to fulfill your extraction requests and are never
              sold or shared with unrelated third parties.
            </li>
            <li>
              <strong className="text-white">Basic Technical Preferences:</strong> Browser{' '}
              <code>localStorage</code> is used for UI settings such as selected platforms, filename
              formats, export mode (CSV/EXIF), and active theme/preferences.
            </li>
          </ul>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-white">3. How We Use Your Data</h2>
          <p>We use your information solely to provide and maintain the Fizain Metadata service:</p>
          <ul className="list-disc space-y-1.5 pl-5 text-zinc-300">
            <li>Authenticate your account and isolate your temporary uploads and Saved Files.</li>
            <li>Analyze your media files via the AI model you select to generate titles, descriptions, categories, and platform-compliant keywords.</li>
            <li>Embed metadata into your media files (when EXIF export is enabled) and package your final downloads.</li>
            <li>Maintain service security, prevent abuse, and respond to support requests.</li>
          </ul>
          <p>
            We <strong className="text-white">never sell, rent, or trade</strong> your personal
            information, API keys, or uploaded media files. We do not use your uploaded images or
            videos to train our own machine learning models.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-white">
            4. Google User Data &amp; Limited Use Disclosure
          </h2>
          <p>
            Fizain Metadata&apos;s use and transfer of information received from Google APIs adheres
            to the{' '}
            <a
              href="https://developers.google.com/terms/api-services-user-data-policy"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-red-400 hover:text-red-300"
            >
              Google API Services User Data Policy
              <ExternalLink className="h-3 w-3" />
            </a>
            , including the Limited Use requirements. We only access the minimum profile identity
            needed to sign you in (name, email, avatar, UID) and do not request access to Gmail,
            Google Drive, Contacts, or Calendar.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-white">
            5. Data Retention &amp; Automatic Deletion
          </h2>
          <ul className="list-disc space-y-1.5 pl-5 text-zinc-300">
            <li>
              <strong className="text-white">Source Uploads:</strong> Raw uploaded images and videos
              are purged from temporary R2 storage immediately after your final export package is
              saved.
            </li>
            <li>
              <strong className="text-white">Generated ZIP Packages:</strong> Saved packages remain
              available in the <em>Saved Files</em> section for <strong className="text-white">2 hours</strong>,
              after which they expire and are removed automatically.
            </li>
            <li>
              <strong className="text-white">Optional 24-Hour Extension:</strong> Users may extend
              one saved package per calendar day to 24-hour retention.
            </li>
            <li>
              <strong className="text-white">Manual Deletion:</strong> You can permanently delete
              any saved package (or clear all saved packages) at any time with one confirmation.
            </li>
          </ul>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-white">
            6. Third-Party Services &amp; Processors
          </h2>
          <p>
            To operate reliably, Fizain Metadata relies on trusted infrastructure providers:
            Google Firebase (authentication &amp; preferences), Cloudflare Workers &amp; R2
            (temporary file storage and delivery), and whichever AI API provider you explicitly
            choose to configure (e.g., Google Gemini, OpenAI, Groq, OpenRouter, xAI, Mistral,
            NVIDIA, DeepSeek, or custom endpoints).
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-white">
            7. Cookies, Analytics &amp; Advertising
          </h2>
          <p>
            Fizain Metadata does not serve third-party behavioral advertising cookies. Essential
            session cookies and browser storage are used solely for authentication, background job
            recovery, and saving your workspace configuration.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-white">8. Your Rights &amp; Contact</h2>
          <p>
            You may request access to, correction of, or deletion of your account data at any time
            by deleting your saved files in the app or contacting us directly at:
          </p>
          <p className="flex flex-wrap items-center gap-2 text-zinc-200">
            <Mail className="h-4 w-4 text-red-400" />
            <a
              href={`mailto:${CONTACT_EMAIL}`}
              className="font-medium text-red-400 hover:text-red-300"
            >
              {CONTACT_EMAIL}
            </a>
            <span className="text-zinc-500">·</span>
            <a
              href={STUDIO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-zinc-300 underline decoration-white/25 underline-offset-2 hover:text-white"
            >
              Fizain Studio ({STUDIO_URL.replace(/^https?:\/\/|\/$/g, '')})
            </a>
          </p>
        </section>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] pt-5 text-xs text-zinc-400">
          <button
            type="button"
            onClick={() => onNavigateLegal('terms')}
            className="text-red-400 hover:text-red-300"
          >
            Read Terms of Service &rarr;
          </button>
          <button type="button" onClick={onBack} className="hover:text-white">
            Return to Fizain Metadata
          </button>
        </div>
      </div>
    </article>
  );
};

export const TermsOfServicePage: React.FC<LegalPageProps> = ({ onBack, onNavigateLegal }) => {
  return (
    <article className="surface-3d mx-auto max-w-4xl space-y-6 rounded-2xl p-6 text-zinc-200 sm:p-10">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-5">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-red-400">
            <FileText className="h-4 w-4" />
            Legal &amp; Terms
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
            Terms of Service
          </h1>
          <p className="text-xs text-zinc-400">
            Fizain Metadata — a web tool created by{' '}
            <a
              href={STUDIO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-zinc-200 underline decoration-white/30 underline-offset-2 hover:text-white"
            >
              Fizain Studio
            </a>{' '}
            · Last updated: {LAST_UPDATED}
          </p>
        </div>

        <button
          type="button"
          onClick={onBack}
          className="btn-3d inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium text-zinc-200 hover:text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to App
        </button>
      </div>

      <div className="space-y-5 text-sm leading-relaxed text-zinc-300">
        <section className="space-y-2">
          <h2 className="text-base font-semibold text-white">1. Acceptance of Terms</h2>
          <p>
            By accessing or using Fizain Metadata ({APP_URL}), operated by{' '}
            <a
              href={STUDIO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-red-400 hover:text-red-300"
            >
              Fizain Studio
            </a>
            , you agree to be bound by these Terms of Service and our{' '}
            <button
              type="button"
              onClick={() => onNavigateLegal('privacy')}
              className="text-red-400 underline decoration-red-400/40 underline-offset-2 hover:text-red-300"
            >
              Privacy Policy
            </button>
            . If you do not agree, please discontinue use of the service.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-white">2. Description of Service</h2>
          <p>
            Fizain Metadata is a browser-accessible productivity tool that helps stock photography,
            illustration, vector, and video contributors generate SEO titles, descriptions,
            categories, marketplace-formatted CSV files, and embedded EXIF/IPTC/XMP metadata for
            platforms such as Adobe Stock, Shutterstock, iStock, Getty Images, Freepik / Magnific,
            Vecteezy, Dreamstime, MiriCanvas, Canva, 123RF, Depositphotos, Alamy, Pngtree, Pikbest,
            Pond5, Envato, Bigstock, and others.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-white">
            3. User Ownership &amp; Content Responsibility
          </h2>
          <ul className="list-disc space-y-1.5 pl-5 text-zinc-300">
            <li>
              You retain full copyright and ownership of all images, videos, and files you upload,
              as well as all generated CSV and embedded media outputs.
            </li>
            <li>
              You confirm that you own or hold the necessary rights to upload and process your media
              files and that your content does not violate copyright, trademark, privacy, or
              applicable laws.
            </li>
            <li>
              Although Fizain Metadata automatically filters common prohibited keywords per
              marketplace, you remain responsible for reviewing generated titles, descriptions, and
              keywords before submitting them to any stock agency.
            </li>
          </ul>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-white">
            4. Temporary Cloud Storage Policy
          </h2>
          <p>
            Fizain Metadata uses temporary object storage solely to process your batch and deliver
            your generated ZIP package. Source uploads are removed immediately after generation
            completes, and generated packages are automatically purged after{' '}
            <strong className="text-white">2 hours</strong> (or 24 hours if you use your one-file
            daily extension). Fizain Studio is not responsible for expired or manually deleted
            downloads — please download your finished files promptly.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-white">5. Acceptable Use</h2>
          <p>You agree not to use Fizain Metadata to:</p>
          <ul className="list-disc space-y-1.5 pl-5 text-zinc-300">
            <li>Upload illegal, abusive, explicit, or malware-infected content.</li>
            <li>Attempt to bypass authentication, access other users&apos; storage, or disrupt service availability.</li>
            <li>Abuse third-party AI API quotas or violate the terms of your chosen AI provider.</li>
            <li>Resell, scrape, or mirror the service without permission from Fizain Studio.</li>
          </ul>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-white">6. Third-Party APIs &amp; Links</h2>
          <p>
            Your use of third-party AI providers (using your own API keys) and external stock
            marketplaces is governed by those providers&apos; respective terms and billing policies.
            We are not responsible for charges incurred on your own API keys or for submission
            approvals/rejections on third-party stock platforms.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-white">
            7. Disclaimer of Warranties &amp; Limitation of Liability
          </h2>
          <p>
            Fizain Metadata is provided on an &ldquo;as is&rdquo; and &ldquo;as available&rdquo;
            basis without warranties of any kind. To the fullest extent permitted by law, Fizain
            Studio shall not be liable for indirect, incidental, or consequential damages resulting
            from your use of the service, expired temporary files, or third-party marketplace
            decisions.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-white">8. Changes &amp; Contact</h2>
          <p>
            We may update these Terms of Service occasionally. Continued use after changes are
            posted constitutes acceptance of the revised terms. For questions, contact us at:
          </p>
          <p className="flex flex-wrap items-center gap-2 text-zinc-200">
            <Mail className="h-4 w-4 text-red-400" />
            <a
              href={`mailto:${CONTACT_EMAIL}`}
              className="font-medium text-red-400 hover:text-red-300"
            >
              {CONTACT_EMAIL}
            </a>
            <span className="text-zinc-500">·</span>
            <a
              href={STUDIO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-zinc-300 underline decoration-white/25 underline-offset-2 hover:text-white"
            >
              Fizain Studio ({STUDIO_URL.replace(/^https?:\/\/|\/$/g, '')})
            </a>
          </p>
        </section>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] pt-5 text-xs text-zinc-400">
          <button
            type="button"
            onClick={() => onNavigateLegal('privacy')}
            className="text-red-400 hover:text-red-300"
          >
            Read Privacy Policy &rarr;
          </button>
          <button type="button" onClick={onBack} className="hover:text-white">
            Return to Fizain Metadata
          </button>
        </div>
      </div>
    </article>
  );
};
