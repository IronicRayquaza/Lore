import Link from 'next/link';

export default function NotFound() {
  return (
    <section className="gutter py-[16vh]">
      <h1 className="display title-xl">There is no page at this address.</h1>
      <p className="lead mt-8 max-w-[44ch]">It may have moved, or the link may have a typing mistake.</p>
      <Link href="/" className="btn-ink mt-9">
        <span>Go to the home page</span>
      </Link>
    </section>
  );
}
