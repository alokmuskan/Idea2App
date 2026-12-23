import { Routes, Route } from "react-router-dom";
import Navbar from "./components/Navbar.jsx";
import Library from "./pages/Library.jsx";
import AddBook from "./pages/AddBook.jsx";
import Stats from "./pages/Stats.jsx";

export default function App() {
  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      <Navbar />
      <main className="mx-auto max-w-4xl px-4 py-8">
        <Routes>
          <Route path="/" element={<Library />} />
          <Route path="/add" element={<AddBook />} />
          <Route path="/stats" element={<Stats />} />
        </Routes>
      </main>
    </div>
  );
}
