'use client';

import Link from 'next/link';
import { LanguageSelect, useLanguage } from '../../../lib/language';

export default function PrintPage() {
  const { t } = useLanguage();
  return <main className="setup-wrap">
    <section className="setup-card">
      <LanguageSelect />
      <h1>{t("Print from your dashboard")}</h1>
      <p className="muted">{t("Open the active request on the computer that received the file.")}</p>
      <Link className="primary full" href="/?dashboard=1">{t("Go to shop dashboard")}</Link>
    </section>
  </main>;
}
