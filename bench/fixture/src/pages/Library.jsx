import { useState } from "react";
import BookCard from "../components/BookCard.jsx";
import { useBooks } from "../context/BooksContext.jsx";

export default function Library() {
  const { books, toggleFinished } = useBooks();
  const [query, setQuery] = useState("");
  const visible = books.filter((book) => book.title.toLowerCase().includes(query.toLowerCase()));

  return (
    <section>
      <h1 className="text-2xl font-bold">Your library</h1>
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search titles"
        className="mt-4 w-full rounded border border-stone-300 px-3 py-2"
      />
      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        {visible.map((book) => (
          <BookCard key={book.id} book={book} onToggle={toggleFinished} />
        ))}
      </div>
    </section>
  );
}
