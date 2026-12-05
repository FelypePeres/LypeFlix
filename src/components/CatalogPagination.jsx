// src/components/CatalogPagination.jsx

export default function CatalogPagination({
  currentPage,
  totalPages,
  totalItems,
  itemsPerPage = 100,
  onPageChange,
  position = 'top',
}) {
  if (totalItems <= 0) return null;

  const startIndex = (currentPage - 1) * itemsPerPage;
  const endIndex = Math.min(startIndex + itemsPerPage, totalItems);
  const startDisplay = totalItems > 0 ? startIndex + 1 : 0;
  const endDisplay = endIndex;

  const canPrev = currentPage > 1;
  const canNext = currentPage < totalPages;

  const rangeText =
    startDisplay === endDisplay
      ? `Mostrando ${startDisplay} de ${totalItems.toLocaleString('pt-BR')} ${totalItems === 1 ? 'título' : 'títulos'}`
      : `Mostrando ${startDisplay}–${endDisplay} de ${totalItems.toLocaleString('pt-BR')} títulos`;

  const pageText = `Página ${currentPage} de ${totalPages}`;

  const containerClasses =
    position === 'top'
      ? 'flex flex-wrap items-center justify-between gap-4 mb-6'
      : 'flex flex-wrap items-center justify-between gap-4 mt-10 pt-6 border-t border-white/[0.08]';

  return (
    <div className={containerClasses}>
      {/* Informações de paginação */}
      <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-sm text-white/80 font-medium">
        <span>{rangeText}</span>
        <span className="text-white/25 hidden sm:inline">•</span>
        <span className="text-xs font-semibold px-3 py-1 rounded-full lype-glass-subpanel text-white/90 uppercase tracking-wider">
          {pageText}
        </span>
      </div>

      {/* Controles de navegação (Anterior / Próxima) */}
      <div
        data-gamepad-row={`catalog-pagination-${position}`}
        className="flex items-center gap-3"
      >
        <button
          type="button"
          disabled={!canPrev}
          onClick={() => onPageChange(currentPage - 1)}
          title="Página anterior"
          aria-label="Página anterior"
          className="flex items-center gap-2 px-4 py-2 rounded-full font-semibold text-sm lype-glass-pill text-white hover:!bg-white hover:!text-black focus:outline-none focus-visible:ring-2 focus-visible:ring-white transition-all duration-200 cursor-pointer disabled:opacity-25 disabled:pointer-events-none"
        >
          <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.3} d="M15 19l-7-7 7-7" />
          </svg>
          <span>Anterior</span>
        </button>

        <button
          type="button"
          disabled={!canNext}
          onClick={() => onPageChange(currentPage + 1)}
          title="Próxima página"
          aria-label="Próxima página"
          className="flex items-center gap-2 px-4 py-2 rounded-full font-semibold text-sm lype-glass-pill text-white hover:!bg-white hover:!text-black focus:outline-none focus-visible:ring-2 focus-visible:ring-white transition-all duration-200 cursor-pointer disabled:opacity-25 disabled:pointer-events-none"
        >
          <span>Próxima</span>
          <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.3} d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </div>
    </div>
  );
}
