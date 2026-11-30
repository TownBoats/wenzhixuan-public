import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import PathEntry from './PathEntry';

/**
 * ReviewEntry：复盘入口。讲过概念后可生成；计划里的概念都讲过且还没有复盘时强调提示；
 * 复盘之后又学了新内容时提示可重新生成。
 */
function ReviewEntry({ available, allTaught, generating, review, stale, onOpen, className }) {
  const { t } = useTranslation();
  if (!available && !review) return null;
  const detail = generating
    ? t('AgentChat.review.generating')
    : review
      ? t(stale ? 'AgentChat.review.stale' : 'AgentChat.review.ready')
      : t(allTaught ? 'AgentChat.review.allTaught' : 'AgentChat.review.entryHint');
  return (
    <PathEntry
      icon="NotebookText"
      title={t('AgentChat.review.entry')}
      detail={detail}
      busy={generating}
      highlight={!review && allTaught && !generating}
      onOpen={onOpen}
      className={className}
    />
  );
}

ReviewEntry.propTypes = {
  /** 讲过至少一个概念 */
  available: PropTypes.bool.isRequired,
  /** 计划里的概念都讲过了 */
  allTaught: PropTypes.bool.isRequired,
  generating: PropTypes.bool.isRequired,
  /** 最新一份复盘；没有时为 null */
  review: PropTypes.object,
  /** 复盘之后又有新的一轮 */
  stale: PropTypes.bool.isRequired,
  onOpen: PropTypes.func.isRequired,
  className: PropTypes.string,
};

export default ReviewEntry;
