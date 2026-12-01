import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  levelSelectToSubmission,
  toAnswerCardModel,
} from '../../pages/AgentChatPage/questionAdapter.js';

describe('toAnswerCardModel', () => {
  it('options 数组转为 ContentParser 形状（按档位为键、每档是带 content 的数组）', () => {
    const model = toAnswerCardModel({
      id: 'q_1',
      text: '问题',
      options: [
        { level: 'basic', text: '大概懂' },
        { level: 'expert', text: '能讲清' },
      ],
    });
    assert.deepEqual(model.answer, {
      basic: [{ content: '大概懂' }],
      expert: [{ content: '能讲清' }],
    });
    assert.equal(model.question, '问题');
  });

  it('缺档只保留实际存在的档位（不得硬编码 5 行）', () => {
    const model = toAnswerCardModel({ id: 'q_1', text: 't', options: [{ level: 'heard', text: '听过' }] });
    assert.deepEqual(Object.keys(model.answer), ['heard']);
  });

  it('同档只留首条；无 options 得空对象', () => {
    const model = toAnswerCardModel({
      id: 'q_1',
      text: 't',
      options: [
        { level: 'basic', text: '首条' },
        { level: 'basic', text: '重复' },
      ],
    });
    assert.equal(model.answer.basic[0].content, '首条');
    assert.equal(model.answer.basic.length, 1);
    assert.deepEqual(toAnswerCardModel({ id: 'q', text: 't' }).answer, {});
  });

  // 回归：空 answer + 声明「已结束」→ 旧组件才会把自定义输入框放出来
  it('始终声明 answerSettled，空候选答案时也要能自定义作答', () => {
    for (const options of [[], undefined]) {
      const model = toAnswerCardModel({ id: 'q_1', text: 't', options });
      assert.deepEqual(model.answer, {});
      assert.equal(model.answerSettled, true);
    }
    assert.equal(
      toAnswerCardModel({ id: 'q_2', text: 't', options: [{ level: 'basic', text: '懂' }] }).answerSettled,
      true,
    );
  });
});

describe('levelSelectToSubmission', () => {
  it('自定义输入路径不带 selectedLevel', () => {
    assert.deepEqual(levelSelectToSubmission('q_1', 'custom', '我自己的回答'), {
      questionId: 'q_1',
      answer: '我自己的回答',
    });
  });

  it('选项作答路径带 selectedLevel', () => {
    assert.deepEqual(levelSelectToSubmission('q_1', 'familiar', '档位文本'), {
      questionId: 'q_1',
      answer: '档位文本',
      selectedLevel: 'familiar',
    });
  });
});
