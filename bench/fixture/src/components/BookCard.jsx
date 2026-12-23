export default function BookCard({ book, onToggle }) {
  return (
    <article className="rounded-lg border border-stone-200 bg-white p-4 shadow-sm">
      <h2 className="font-semibold">{book.title}</h2>
      <p className="text-sm text-stone-600">by {book.author}</p>
      <p className="mt-2 text-xs text-stone-500">{book.tags.join(", ")}</p>
      <button
        type="button"
        onClick={() => onToggle(book.id)}
        className="mt-3 rounded bg-stone-900 px-3 py-1 text-xs text-white"
      >
        {book.finished ? "Finished" : "Mark finished"}
      </button>
    </article>
  );
}
