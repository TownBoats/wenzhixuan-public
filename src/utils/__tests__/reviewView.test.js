/**
 * 复盘视图（V4）的纯函数：概念图分层、误解来源取回当时的原话。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { conceptLevels } from '../conceptGraph.js';
import { findReviewOriginal } from '../conversationState.js';

const ids = (rows) => rows.map((row) => row.map((concept) => concept.id));

test('概念图分层：没有前置在第 0 层，否则为前置最大层数 + 1；同层保持计划顺序', () => {
  const concepts = [
    { id: 'b', requires: ['a'] },
    { id: 'a', requires: [] },
    { id: 'd', requires: ['b', 'c'] },
    { id: 'c', requires: [] },
    { id: 'e', requires: ['a'] },
  ];
  assert.deepEqual(ids(conceptLevels(concepts)), [['a', 'c'], ['b', 'e'], ['d']]);
});

test('概念图分层：计划外的前置忽略；有环时不死循环', () => {
  assert.deepEqual(ids(conceptLevels([{ id: 'a', requires: ['gone'] }, { id: 'b', requires: ['a'] }])), [['a'], ['b']]);
  const cyclic = conceptLevels([{ id: 'a', requires: ['b'] }, { id: 'b', requires: ['a'] }]);
  assert.equal(cyclic.flat().length, 2);
  assert.deepEqual(conceptLevels(null), []);
});

test('取回原话：题目给题干与回答（区分手写、点选、跳过），消息给原文；找不到或已作废为 null', () => {
  const turns = [
    {
      id: 't1',
      userMessage: { text: '教我闭包', source: 'input' },
      questions: [
        { id: 'k1', text: '题一', state: 'answered', answer: '我写的', selectedLevel: null },
        { id: 'k2', text: '题二', state: 'answered', answer: '选项文字', selectedLevel: 'basic' },
        { id: 'k3', text: '题三', state: 'skipped', answer: null, resolution: 'explain' },
        { id: 'k4', text: '题四', state: 'skipped', resolution: 'superseded' },
      ],
    },
    { id: 't2', userMessage: { text: '要求调整学习计划：多举例', source: 'plan_request', requestText: '多举例' }, questions: [] },
    { id: 't3', userMessage: { text: '答案汇总', source: 'answer' }, questions: [] },
  ];
  assert.deepEqual(findReviewOriginal(turns, { turnId: 't1', questionId: 'k1' }), { kind: 'question', question: '题一', answer: '我写的', picked: false, skipped: false });
  assert.deepEqual(findReviewOriginal(turns, { turnId: 't1', questionId: 'k2' }).picked, true);
  assert.deepEqual(findReviewOriginal(turns, { turnId: 't1', questionId: 'k3' }), { kind: 'question', question: '题三', answer: '', picked: false, skipped: true });
  assert.equal(findReviewOriginal(turns, { turnId: 't1', questionId: 'k4' }), null, '重试作废的题');
  assert.deepEqual(findReviewOriginal(turns, { turnId: 't1' }), { kind: 'message', text: '教我闭包' });
  assert.deepEqual(findReviewOriginal(turns, { turnId: 't2' }), { kind: 'message', text: '多举例' }, '计划调整只取学生原话');
  assert.equal(findReviewOriginal(turns, { turnId: 't3' }), null, '答案汇总不是学生写的消息');
  assert.equal(findReviewOriginal(turns, { turnId: 'gone' }), null);
});
