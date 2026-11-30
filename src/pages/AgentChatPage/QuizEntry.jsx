import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import PathEntry from './PathEntry';

/**
 * QuizEntry：小测入口。讲过概念后可出题；有上次结果时显示得分，点开可查看。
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
  return <PathEntry icon="ListChecks" title={t('AgentChat.quiz.entry')} detail={detail} busy={generating} onOpen={onOpen} className={className} />;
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
