/** className 合并：自定义字号与文字颜色互不覆盖，且与 tailwind.config.js 一致。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { cn } from '../../components/ui/cn.js';

const config = readFileSync(new URL('../../../tailwind.config.js', import.meta.url), 'utf8');
const sizes = [...config.match(/fontSize: \{([^]*?)\n {6}\}/)[1].matchAll(/'([\w-]+)':\s*\[/g)].map((match) => match[1]);

test('配置里的每个自定义字号都能与文字颜色并存', () => {
  assert.ok(sizes.length > 0);
  for (const size of sizes) {
    assert.equal(cn(`text-${size}`, 'text-sage-700'), `text-${size} text-sage-700`, size);
  }
});

test('字号不删除写在前面的行高', () => {
  assert.equal(cn('leading-relaxed', 'text-small'), 'leading-relaxed text-small');
  assert.equal(cn('leading-relaxed', 'leading-none'), 'leading-none');
});

test('字号之间、颜色之间仍然后者覆盖前者', () => {
  assert.equal(cn('text-body', 'text-caption'), 'text-caption');
  assert.equal(cn('text-sm', 'text-small'), 'text-small');
  assert.equal(cn('text-ink-500', 'text-current'), 'text-current');
});
