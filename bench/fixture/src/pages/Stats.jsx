import { useMemo } from "react";
import StatCard from "../components/StatCard.jsx";
import { useBooks } from "../context/BooksContext.jsx";

export default function Stats() {
  const { books } = useBooks();
  const finished = useMemo(() => books.filter((book) => book.finished), [books]);
  const pagesRead = finished.reduce((total, book) => total + book.pages, 0);

  return (
    <section>
      <h1 className="text-2xl font-bold">Reading stats</h1>
      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        <StatCard label="Books" value={books.length} />
        <StatCard label="Finished" value={finished.length} />
        <StatCard label="Pages read" value={pagesRead.toLocaleString()} />
      </div>
    </section>
  );
}
