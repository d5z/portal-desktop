import { t } from '../../locales/chat';
import { Icon } from '../../shared/icons/icon';
/** Fixed-size placeholders keep loading calm without mounting message resources. */
export function SceneLoading({ sceneName }: { sceneName: string }) {
  return (
    <div className="chat-scene-loading" role="status" aria-label={t('loadingConversation')}>
      <div className="scene-loading-heading" aria-hidden="true">
        <div className="scene-loading-mark">
          <Icon name="chat-loading" fill="none" />
        </div>
        <h2>{t('restoringConversation')}</h2>
        {sceneName && <p title={sceneName}>{sceneName}</p>}
      </div>
      <div className="scene-loading-transcript" aria-hidden="true">
        <div className="scene-loading-turn scene-loading-sent">
          <div className="scene-loading-bubble">
            <i />
            <i />
          </div>
        </div>
        <div className="scene-loading-turn scene-loading-reply">
          <span className="scene-loading-author" />
          <div className="scene-loading-bubble">
            <i />
            <i />
            <i />
          </div>
        </div>
        <div className="scene-loading-turn scene-loading-sent scene-loading-last">
          <div className="scene-loading-bubble">
            <i />
          </div>
        </div>
      </div>
    </div>
  );
}
