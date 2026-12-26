import { createContext, useContext, useEffect, useState } from "react";
import { initialBooks } from "../data/books.js";

const BooksContext = createContext(null);

function loadBooks() {
  const saved = localStorage.getItem("shelfie:books");
  return saved ? JSON.parse(saved) : initialBooks;
}

export function BooksProvider({ children }) {
  const [books, setBooks] = useState(loadBooks);

  useEffect(() => {
    localStorage.setItem("shelfie:books", JSON.stringify(books));
  }, [books]);

  function addBook(book) {
    setBooks((prev) => [...prev, { ...book, id: Date.now(), finished: false, tags: [] }]);
  }

  function toggleFinished(id) {
    setBooks((prev) => prev.map((b) => (b.id === id ? { ...b, finished: !b.finished } : b)));
  }

  return (
    <BooksContext.Provider value={{ books, addBook, toggleFinished }}>{children}</BooksContext.Provider>
  );
}

export function useBooks() {
  return useContext(BooksContext);
}
