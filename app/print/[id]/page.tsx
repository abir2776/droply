import Link from 'next/link';

export default function PrintPage() {
  return <main className="setup-wrap">
    <section className="setup-card">
      <h1>Print from your dashboard</h1>
      <p>Open the active request on the computer that received the file.</p>
      <Link href="/?dashboard=1">Go to shop dashboard</Link>
    </section>
  </main>;
}
