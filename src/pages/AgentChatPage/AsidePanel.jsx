import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { Button, Icon, Textarea, cn } from '@/components/ui';
import MarkdownContent from '../../components/MessageContent/MarkdownContent';
import { ASIDE_MAX_QUESTIONS, ASIDE_STATUS } from '../../utils/conversationState';

/**
 * AsidePanel：概念浮窗。就某个概念或选中的一段话单独讲，不进主线。
 *
 * - 不遮挡交互：非模态，宽屏在右下角浮起，窄屏是底部抽屉
 * - 只渲染旁注投影并调用回调；讲解、取消、重试、加进主线都由会话命令完成
 * - Esc 关闭并把焦点还给打开它的元素
 */

const STATUS_KEYS = {
  [ASIDE_STATUS.CANCELLED]: 'AgentChat.aside.cancelled',
  [ASIDE_STATUS.TIMEOUT]: 'AgentChat.aside.timeout',
  [ASIDE_STATUS.FAILED]: 'AgentChat.aside.failed',
  [ASIDE_STATUS.INTERRUPTED]: 'AgentChat.aside.interrupted',
};

function AsidePanel({ aside, title, ready, canAddToMain, onFollowUp, onRetry, onStop, onAddToMain, onJump, onClose }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState('');
  const rootRef = useRef(null);
  const endRef = useRef(null);

  const streaming = aside.status === ASIDE_STATUS.STREAMING;
  const last = aside.messages.at(-1);
  const asked = aside.messages.filter((item) => item.role === 'user').length;
  const canRetry = !streaming && last?.role === 'user';
  const limitReached = asked >= ASIDE_MAX_QUESTIONS;
  const canFollowUp = ready && !streaming && last?.role === 'assistant' && !limitReached;

  // 打开或换一条旁注时把焦点移进浮窗，便于键盘继续操作
  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
  }, [aside.id]);

  // 非模态：焦点可能在页面别处，Esc 在窗口层监听
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      closeRef.current();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // 新内容出现时浮窗内滚到底，不动主页面
  useEffect(() => {
    const box = endRef.current?.parentElement;
    if (box) box.scrollTop = box.scrollHeight;
  }, [aside.messages.length, aside.pending, aside.status]);

  const submit = () => {
    const text = draft.trim();
    if (!text || !canFollowUp) return;
    if (onFollowUp(text)) setDraft('');
  };

  const statusText =
    aside.status === ASIDE_STATUS.FAILED && aside.detail
      ? t('AgentChat.aside.failedDetail', { detail: aside.detail })
      : STATUS_KEYS[aside.status] && canRetry
        ? t(STATUS_KEYS[aside.status])
        : '';

  return (
    <section
      ref={rootRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="false"
      aria-labelledby="aside-panel-title"
      className={cn(
        'fixed z-40 flex flex-col bg-white shadow-lift ring-1 ring-paper-200 outline-none',
        'inset-x-0 bottom-0 max-h-[78dvh] rounded-t-lg',
        'sm:inset-x-auto sm:bottom-28 sm:right-6 sm:max-h-[min(38rem,72dvh)] sm:w-[26rem] sm:rounded-lg',
      )}
    >
      <header className="flex items-start gap-2 border-b border-paper-200/70 px-4 pb-2.5 pt-3">
        <Icon name="MessageCircleQuestion" size={16} className="mt-0.5 text-sage-700" />
        <div className="min-w-0 flex-1">
          <p className="text-caption text-ink-500">{t('AgentChat.aside.title')}</p>
          <h2 id="aside-panel-title" className="line-clamp-2 break-words text-body font-semibold text-ink-900">
            {title}
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('AgentChat.aside.close')}
          title={t('AgentChat.aside.close')}
          className="shrink-0 rounded-sm p-1.5 text-ink-500 transition-colors duration-fast hover:bg-paper-100 hover:text-ink-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/30"
        >
          <Icon name="X" size={16} className="text-current" />
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3 scrollbar-custom" aria-live="polite">
        {aside.messages.map((message, index) =>
          message.role === 'user' ? (
            // 首问是程序按入口生成的，标题已经说明，不重复显示
            index === 0 ? null : (
              <p key={index} className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-md bg-sage-50 px-3 py-2 text-small text-ink-900">
                {message.text}
              </p>
            )
          ) : (
            <div key={index} className="min-w-0">
              <MarkdownContent content={message.text} compact />
            </div>
          ),
        )}
        {streaming && (
          <div className="min-w-0">
            {aside.pending ? (
              <MarkdownContent content={aside.pending} compact />
            ) : (
              <p className="text-small text-ink-500">{t('AgentChat.aside.streaming')}</p>
            )}
          </div>
        )}
        {statusText && (
          <div className="flex flex-wrap items-center gap-2 rounded-sm bg-paper-100/70 px-3 py-2 text-small text-ink-700">
            <Icon name={aside.status === ASIDE_STATUS.FAILED || aside.status === ASIDE_STATUS.TIMEOUT ? 'TriangleAlert' : 'Info'} size={14} className="text-sun-700" />
            <span className="min-w-0 flex-1">{statusText}</span>
            <Button intent="secondary" size="sm" onClick={onRetry} disabled={!ready}>
              <Icon name="RefreshCw" size={14} className="text-current" />
              {t('AgentChat.aside.retry')}
            </Button>
          </div>
        )}
        {limitReached && !streaming && (
          <p className="text-caption text-ink-500">{t('AgentChat.aside.limit', { count: ASIDE_MAX_QUESTIONS })}</p>
        )}
        <div ref={endRef} />
      </div>

      <footer className="space-y-2 border-t border-paper-200/70 px-4 pb-4 pt-2.5">
        <div className="flex items-end gap-2">
          <Textarea
            rows={1}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
            }}
            // 讲解中仍可先写下一问（只是发不出去），焦点不会因禁用而丢失
            disabled={!ready || limitReached}
            placeholder={ready ? t('AgentChat.aside.followUpPlaceholder') : t('AgentChat.aside.notConfigured')}
            aria-label={t('AgentChat.aside.followUpPlaceholder')}
            className="min-h-9 py-1.5"
          />
          {streaming ? (
            <Button intent="secondary" size="md" className="shrink-0 whitespace-nowrap" onClick={onStop}>
              <Icon name="Square" size={14} className="text-current" />
              {t('AgentChat.aside.stop')}
            </Button>
          ) : (
            <Button intent="primary" size="md" className="shrink-0 whitespace-nowrap" onClick={submit} disabled={!canFollowUp || !draft.trim()}>
              {t('AgentChat.aside.send')}
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            intent="secondary"
            size="sm"
            onClick={onAddToMain}
            disabled={!canAddToMain}
            title={canAddToMain ? t('AgentChat.aside.addToMainHint') : t('AgentChat.aside.addToMainBusy')}
          >
            <Icon name="CornerDownLeft" size={14} className="text-current" />
            {t('AgentChat.aside.addToMain')}
          </Button>
          {onJump && (
            <Button intent="ghost" size="sm" onClick={onJump}>
              <Icon name="BookOpen" size={14} className="text-current" />
              {t('AgentChat.aside.jump')}
            </Button>
          )}
          <span className="ml-auto text-caption text-ink-500">{t('AgentChat.aside.note')}</span>
        </div>
      </footer>
    </section>
  );
}

AsidePanel.propTypes = {
  /** `renderedTurns[i].asides[j]` */
  aside: PropTypes.shape({
    id: PropTypes.string.isRequired,
    messages: PropTypes.arrayOf(PropTypes.shape({ role: PropTypes.string, text: PropTypes.string })).isRequired,
    status: PropTypes.string.isRequired,
    pending: PropTypes.string,
    detail: PropTypes.string,
  }).isRequired,
  /** 问的是什么：概念名或选中的片段 */
  title: PropTypes.string.isRequired,
  /** 主模型已配置 */
  ready: PropTypes.bool.isRequired,
  /** 主运行不在进行中且已配置 */
  canAddToMain: PropTypes.bool.isRequired,
  /** 追问；返回是否已发出 */
  onFollowUp: PropTypes.func.isRequired,
  onRetry: PropTypes.func.isRequired,
  onStop: PropTypes.func.isRequired,
  onAddToMain: PropTypes.func.isRequired,
  /** 概念讲过时跳到那一轮；没有则不显示 */
  onJump: PropTypes.func,
  onClose: PropTypes.func.isRequired,
};

export default AsidePanel;
