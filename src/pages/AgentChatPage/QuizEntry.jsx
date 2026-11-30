import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { Icon, cn } from '@/components/ui';

/**
 * QuizEntry：学习路径展开区与窄屏计划浮层里的小测入口。
 * 讲过概念后可出题；有上次结果时显示得分，点开可查看。
 */
function QuizEntry({ available, generating, latest, onOpen, className }) {
  const { t } = useTranslation();
  if (!available && !latest) return null;
  const submitted = Boolean(latest?.results);
  const correct = submitted ? latest.questions.filter((question, index) => latest.answers[index] === question.answerIndex).length : 0;
  const detail = generating
    ? t('AgentChat.quiz.generating')
    : latest && !submitted
      ? t('AgentChat.quiz.unfinished')
      : submitted
        ? t('AgentChat.quiz.last', { correct, total: latest.questions.length })
        : t('AgentChat.quiz.entryHint');
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'flex w-full items-center gap-3 rounded-lg border border-paper-200 bg-white px-4 py-3 text-left transition-colors duration-fast hover:bg-paper-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/40',
        className,
      )}
    >
      <Icon
        name={generating ? 'LoaderCircle' : 'ListChecks'}
        size={16}
        className={cn('text-sage-700', generating && 'animate-spin motion-reduce:animate-none')}
      />
      <span className="min-w-0 flex-1">
        <span className="block text-body font-medium text-ink-900">{t('AgentChat.quiz.entry')}</span>
        <span className="block break-words text-small text-ink-500">{detail}</span>
      </span>
      <Icon name="ChevronRight" size={16} className="text-ink-500" />
    </button>
  );
}

QuizEntry.propTypes = {
  /** 讲过至少一个概念 */
  available: PropTypes.bool.isRequired,
  generating: PropTypes.bool.isRequired,
  /** 最近一次小测；没有时为 null */
  latest: PropTypes.object,
  onOpen: PropTypes.func.isRequired,
  className: PropTypes.string,
};

export default QuizEntry;
