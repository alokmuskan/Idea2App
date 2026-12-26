import { renderLogo, sanitizeBrand } from "../lib/brand.js";

export default function BrandLogo({ brand, size = 40 }) {
  const safeBrand = sanitizeBrand(brand);
  if (!safeBrand) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={`data:image/svg+xml,${encodeURIComponent(renderLogo(safeBrand))}`}
      width={size}
      height={size}
      alt=""
      className="shrink-0"
    />
  );
}
