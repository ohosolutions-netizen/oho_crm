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
    </div>
  );
}
