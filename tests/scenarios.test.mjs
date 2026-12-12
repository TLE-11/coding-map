import test from 'node:test';
import assert from 'node:assert/strict';
import {validateScenarios} from '../scripts/scenarios.mjs';

const step = {node:'A', doc:'start', text:'申请到达', state:'待处理'};
const scenario = {id:'happy-path', title:'正常申请', tab:'flow', steps:[step]};
function check(scenarios) {
  validateScenarios({docs:[{id:'start'}], scenarios}, ['flow']);
}

test('保留历史数据，允许独立场景共用节点与说明卡', () => {
  check(undefined);
  check([]);
  check([scenario, {...scenario, id:'denied', steps:[{...step, state:undefined}]}]);
});

test('拒绝场景 id 冲突、未保留的页签和空路径', () => {
  assert.throws(() => check([scenario, scenario]), /id 重复/);
  assert.throws(() => check([{...scenario, id:'invalid id'}]), /格式无效/);
  assert.throws(() => check([{...scenario, tab:'over'}]), /页签/);
  assert.throws(() => check([{...scenario, steps:[]}]), /步骤/);
});

test('步骤引用和数据格式错误精确到场景和步骤下标', () => {
  for (const invalid of [{doc:'missing'}, {node:'A --> B'}, {text:' '}, {state:{}}]) {
    assert.throws(() => check([{...scenario, steps:[step, {...step, ...invalid}]}]),
      /scenarios\[0\]\.steps\[1\]/);
  }
});
