import type { CSSProperties } from "react";

/** Decorative only: CSS animates the scene without timers or CRM state. */
export default function SailingWallpaper() {
  return (
    <div className="sailing-wallpaper" aria-hidden="true">
      <div className="sailing-wallpaper-scene" />
      <div className="sailing-wallpaper-shimmer" />
      <div className="sailing-wallpaper-voyage">
        <div className="sailing-wallpaper-boat" />
      </div>
      <div className="sailing-wallpaper-veil" />
      <div className="sailing-wallpaper-particles">
        {Array.from({ length: 64 }, (_, index) => (
          <span
            key={index}
            style={{
              left: `${(index * 37.7) % 100}%`,
              "--particle-size": `${1.5 + (index % 4) * 0.6}px`,
              "--particle-duration": `${20 + (index % 9) * 3}s`,
              "--particle-delay": `${-((index * 7.3) % 44)}s`,
              "--particle-drift": `${30 + (index % 7) * 18}px`,
            } as CSSProperties}
          />
        ))}
      </div>
    </div>
  );
}
