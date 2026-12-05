// src/components/MyListCardButton.jsx

export function MyListIcon({ isSaved, className = 'w-4 h-4 shrink-0' }) {
  if (isSaved) {
    return (
      <svg className={className} fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 3a2 2 0 00-2 2v16l8-4.8L20 21V5a2 2 0 00-2-2H6z" />
      </svg>
    );
  }

  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M12 5v14M5 12h14" />
    </svg>
  );
}

export default function MyListCardButton({
  item,
  isSaved,
  onToggle,
  tabIndex = 0,
}) {
  if (!item) return null;

  const actionLabel = isSaved ? 'Remover da Minha lista' : 'Adicionar à Minha lista';
  const accessibleLabel = item.Name ? `${actionLabel}: ${item.Name}` : actionLabel;

  return (
    <button
      type="button"
      tabIndex={tabIndex}
      data-gamepad-ignore="true"
      aria-label={accessibleLabel}
      aria-pressed={isSaved}
      title={actionLabel}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.detail > 0) {
          e.currentTarget.blur();
        }
        if (onToggle) {
          onToggle(item);
        }
      }}
      className={`my-list-card-btn !p-0 w-8 h-8 rounded-full flex items-center justify-center backdrop-blur-md shadow-lg transition-all duration-200 cursor-pointer hover:scale-110 active:scale-95 outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white ${
        isSaved
          ? 'text-emerald-400 bg-black/75 hover:bg-black/90 border border-emerald-400/60'
          : 'text-white bg-black/60 hover:bg-black/85 border border-white/25 hover:border-white/50'
      }`}
    >
      <MyListIcon isSaved={isSaved} className="w-4 h-4 shrink-0" />
    </button>
  );
}

export function CardActionsOverlay({
  item,
  showPlayed = false,
  isWatched = false,
  onTogglePlayed,
  showMyList = false,
  isSaved = false,
  onToggleMyList,
  tabIndex = 0,
}) {
  if (!showPlayed && !showMyList) return null;

  const playedLabel = isWatched ? 'Marcar como não assistido' : 'Marcar como assistido';
  const playedAccessibleLabel = item?.Name ? `${playedLabel}: ${item.Name}` : playedLabel;

  return (
    <div className="card-action-overlay absolute top-2.5 right-2.5 z-30 flex flex-col items-center gap-1.5 transition-opacity duration-200">
      {showPlayed && (
        <button
          type="button"
          tabIndex={tabIndex}
          data-gamepad-ignore="true"
          aria-label={playedAccessibleLabel}
          aria-pressed={isWatched}
          title={playedLabel}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.detail > 0) {
              e.currentTarget.blur();
            }
            if (onTogglePlayed) {
              onTogglePlayed(e, item);
            }
          }}
          className={`!p-0 w-8 h-8 rounded-full flex items-center justify-center backdrop-blur-md shadow-lg transition-all duration-200 cursor-pointer hover:scale-110 active:scale-95 outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white ${
            isWatched
              ? 'text-red-500 bg-black/75 hover:bg-black/90 border border-red-500/50'
              : 'text-white bg-black/60 hover:bg-black/85 border border-white/25 hover:border-white/50'
          }`}
        >
          <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M5 13l4 4L19 7" />
          </svg>
        </button>
      )}

      {showMyList && (
        <MyListCardButton
          item={item}
          isSaved={isSaved}
          onToggle={onToggleMyList}
          tabIndex={tabIndex}
        />
      )}
    </div>
  );
}
