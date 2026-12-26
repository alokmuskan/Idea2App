import { NavLink } from "react-router-dom";

const links = [
  { to: "/", label: "Library" },
  { to: "/add", label: "Add book" },
  { to: "/stats", label: "Stats" },
];

export default function Navbar() {
  return (
    <nav className="border-b border-stone-200 bg-white">
      <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-4 px-4 py-3">
        <span className="text-lg font-bold">Shelfie</span>
        {links.map((link) => (
          <NavLink key={link.to} to={link.to} className="text-sm text-stone-600 hover:text-stone-900">
            {link.label}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}
