import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { Button, cn } from '@/components/ui';
import { RESOLUTION_SUPERSEDED } from '../../utils/conversationState';
import LearningPath from './LearningPath';
import QuestionDeck, { QuestionNotes } from './QuestionDeck';
import { PREPARING, mergeQuestions } from './mergeQuestions';

export const LAYOUT_SIDE = 'side';
export const LAYOUT_TAB = 'tab';

const isSuperseded = (question) => question.resolution === RESOLUTION_SUPERSEDED;
const isWaiting = (question) => question.state === 'pending' || question.state === PREPARING;

/**
 * LessonPanel：学习路径加题卡。宽屏在右侧吸附；窄屏作为「问题」标签页，路径交给页头的计划行。
 * 两种布局是同一个组件实例，跨断点缩放时草稿不丢。
 *
 * - 有题要答时路径收成细脊，没题时展开成完整计划；用户的开合只对当前这一轮有效
 * - 查看旧轮时题卡只隐藏不卸载，草稿保留
 */
function LessonPanel({
  plan,
  taught,
  showTaught,
  running,
  onRequestChange,
  canContinue,
  onContinue,
  quizEntry,
  latestTurn,
  pickedTurn,
  pickedNumber,
  onShowLatest,
  deskRef,
  onSubmit,
  onSkip,
  onExplain,
  height,
  layout = LAYOUT_SIDE,
  visible = true,
}) {
  const { t } = useTranslation();
  const [choice, setChoice] = useState(null);
  const refocusRef = useRef(false);
  const latestId = latestTurn?.id ?? null;

  const latestQuestions = latestTurn ? mergeQuestions(latestTurn.questions, latestTurn.blocks) : [];
  const deckQuestions = latestQuestions.filter((question) => !isSuperseded(question));
  const voided = latestQuestions.filter(isSuperseded);
  const waiting = deckQuestions.filter(isWaiting).length;
  const hasDesk = Boolean(pickedTurn) || latestQuestions.length > 0;

  const chosen = choice?.turnId === latestId ? choice.expanded : null;
  const side = layout === LAYOUT_SIDE;
  const expanded = side && Boolean(plan) && (!hasDesk || (!pickedTurn && (chosen ?? waiting === 0)));
  const choose = (value) => setChoice({ turnId: latestId, expanded: value });

  // 最后一题提交后进入新一轮：焦点留在右侧，不掉回页面顶端
  useEffect(() => {
    if (!refocusRef.current) return;
    refocusRef.current = false;
    deskRef.current?.focus({ preventScroll: true });
  }, [latestId, deskRef]);

  return (
    <aside
      ref={deskRef}
      tabIndex={-1}
      aria-label={t('AgentChat.panel.label')}
      id="lesson-questions"
      style={side && height ? { height } : undefined}
      className={cn(
        'outline-none',
        side
          ? 'sticky top-0 col-start-2 row-span-2 row-start-1 grid h-dvh min-h-0 grid-cols-[4rem_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] self-start'
          : 'col-start-1 row-start-1 mx-auto w-full min-w-0 max-w-3xl px-4 py-6 sm:px-6',
        !visible && 'hidden',
      )}
    >
      {side && plan && (
        <LearningPath
          plan={plan}
          taught={taught}
          showTaught={showTaught}
          expanded={expanded}
          canCollapse={hasDesk}
          waiting={waiting}
          onToggle={() => {
            if (pickedTurn) onShowLatest();
            choose(!expanded);
          }}
          // 正在填写调整内容时，不因为新问题到达而自动收起
          onFormFocus={() => choose(true)}
          running={running}
          onRequestChange={onRequestChange}
          canContinue={canContinue}
          onContinue={onContinue}
          quizEntry={quizEntry}
        />
      )}

      <div
        hidden={expanded}
        // 选中题目里的文字可以「问一问」，旁注挂在题目所在的轮次
        data-aside-turn={pickedTurn?.id ?? latestId ?? undefined}
        className={
          side
            ? 'col-start-2 row-start-1 min-h-0 overflow-y-auto pb-10 pl-3 pr-6 pt-[clamp(1.25rem,9vh,5.5rem)] scrollbar-none xl:pr-9'
            : 'pb-10'
        }
      >
        {pickedTurn && (
          <div>
            <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
              <span className="text-small text-ink-500">{t('AgentChat.panel.viewingOld', { number: pickedNumber })}</span>
              <Button intent="secondary" size="sm" onClick={onShowLatest}>
                {t('AgentChat.panel.backToLatest')}
              </Button>
            </div>
            <QuestionNotes questions={mergeQuestions(pickedTurn.questions, pickedTurn.blocks)} />
          </div>
        )}
        <div hidden={Boolean(pickedTurn)}>
          {deckQuestions.length > 0 && (
            <QuestionDeck
              key={latestId}
              questions={deckQuestions}
              canAnswer={latestTurn.status === 'awaiting_user'}
              refocusRef={refocusRef}
              onSubmit={onSubmit}
              onSkip={onSkip}
              onExplain={onExplain}
            />
          )}
          {voided.length > 0 && (
            <div className="mt-10 opacity-80">
              <QuestionNotes questions={voided} />
            </div>
          )}
        </div>
      </div>

    </aside>
  );
}

LessonPanel.propTypes = {
  plan: PropTypes.object,
  taught: PropTypes.arrayOf(PropTypes.string).isRequired,
  showTaught: PropTypes.bool.isRequired,
  running: PropTypes.bool.isRequired,
  onRequestChange: PropTypes.func.isRequired,
  canContinue: PropTypes.bool.isRequired,
  onContinue: PropTypes.func.isRequired,
  /** 小测入口（页面渲染好的元素），显示在学习路径展开区 */
  quizEntry: PropTypes.node,
  latestTurn: PropTypes.object,
  /** 正在查看的旧轮；空表示最新一轮 */
  pickedTurn: PropTypes.object,
  pickedNumber: PropTypes.number.isRequired,
  onShowLatest: PropTypes.func.isRequired,
  deskRef: PropTypes.object.isRequired,
  onSubmit: PropTypes.func.isRequired,
  onSkip: PropTypes.func.isRequired,
  onExplain: PropTypes.func.isRequired,
  /** 与滚动区同高，吸附时始终占满可视区域 */
  height: PropTypes.number,
  layout: PropTypes.oneOf([LAYOUT_SIDE, LAYOUT_TAB]),
  /** 窄屏未选中「问题」标签时隐藏（不卸载） */
  visible: PropTypes.bool,
};

export default LessonPanel;
