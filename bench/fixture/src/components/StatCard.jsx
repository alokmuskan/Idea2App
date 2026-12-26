export default function StatCard({ label, value }) {
  return (
    <div className="rounded-lg border border-stone-200 bg-white p-4 text-center">
      <p className="text-2xl font-bold">{value}</p>
      <p className="text-sm text-stone-600">{label}</p>
    </div>
  );
}
