import { useTranslation } from 'react-i18next';

const loadAllOverlayAnimationStyle = `
@keyframes loadAllOverlayAutoFade {
  0%, 80% { opacity: 1; }
  100% { opacity: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .load-all-overlay-auto-fade {
    animation: none !important;
  }
}
`;

type LoadAllMessagesOverlayProps = {
  showLoadAllOverlay: boolean;
  isLoadingAllMessages: boolean;
  loadAllJustFinished: boolean;
  totalMessages: number;
  onLoadAllMessages: () => void;
};

/**
 * Rendered by chat's ChatMessagesPane to offer loading a long session's full
 * history when only the most recent page has been fetched.
 */
export default function LoadAllMessagesOverlay({
  showLoadAllOverlay,
  isLoadingAllMessages,
  loadAllJustFinished,
  totalMessages,
  onLoadAllMessages,
}: LoadAllMessagesOverlayProps) {
  const { t } = useTranslation('chat');
  const visible = showLoadAllOverlay || isLoadingAllMessages || loadAllJustFinished;

  // The sticky holder always stays in the transcript at zero height and the
  // prompt is drawn over the rows. Rendered only while visible, it pushed the
  // transcript down by its height plus a row gap each time it appeared at the
  // top and pulled it back when it faded, a jump the browser cannot absorb at
  // scroll position 0.
  return (
    <div className="pointer-events-none sticky top-2 z-20 h-0">
      {visible && (
        <div
          className={`flex justify-center ${!isLoadingAllMessages ? 'load-all-overlay-auto-fade' : ''}`}
          style={!isLoadingAllMessages ? { animation: 'loadAllOverlayAutoFade 2500ms ease forwards' } : undefined}
        >
          <style>{loadAllOverlayAnimationStyle}</style>
          {loadAllJustFinished ? (
            <div className="flex items-center space-x-2 rounded-full bg-green-600 px-4 py-1.5 text-xs font-medium text-white shadow-lg dark:bg-green-500 rtl:space-x-reverse">
              <svg className="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
              </svg>
              <span>{t('session.messages.allLoaded')}</span>
            </div>
          ) : (
            <button
              className="pointer-events-auto flex items-center space-x-2 rounded-full bg-blue-600 px-4 py-1.5 text-xs font-medium text-white shadow-lg transition-all duration-200 hover:scale-105 hover:bg-blue-700 disabled:cursor-wait disabled:opacity-75 dark:bg-blue-500 dark:hover:bg-blue-600 rtl:space-x-reverse"
              onClick={onLoadAllMessages}
              disabled={isLoadingAllMessages}
            >
              {isLoadingAllMessages && (
                <div className="h-3 w-3 animate-spin rounded-full border-2 border-white/30 border-t-white" />
              )}
              <span>
                {isLoadingAllMessages
                  ? t('session.messages.loadingAll')
                  : <>{t('session.messages.loadAll')} {totalMessages > 0 && `(${totalMessages})`}</>}
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
