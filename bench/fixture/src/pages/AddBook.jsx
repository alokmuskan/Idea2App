import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useBooks } from "../context/BooksContext.jsx";

const emptyForm = { title: "", author: "", pages: "" };

export default function AddBook() {
  const [form, setForm] = useState(emptyForm);
  const { addBook } = useBooks();
  const navigate = useNavigate();

  function handleSubmit(event) {
    event.preventDefault();
    addBook({ ...form, pages: Number(form.pages) });
    navigate("/");
  }

  return (
    <form onSubmit={handleSubmit} className="grid max-w-md gap-4">
      <h1 className="text-2xl font-bold">Add a book</h1>
      {Object.keys(emptyForm).map((field) => (
        <input
          key={field}
          required
          value={form[field]}
          onChange={(event) => setForm({ ...form, [field]: event.target.value })}
          placeholder={field}
          className="rounded border border-stone-300 px-3 py-2"
        />
      ))}
      <button type="submit" className="rounded bg-stone-900 px-4 py-2 text-white">
        Save book
      </button>
    </form>
  );
}
