/**
 * 选项取值语义的单测。
 *
 * 回归背景（MaaEnd #8116）：配置里缺少某个选项键时，UI 曾把 switch 当作 false 显示，
 * 而 pipeline_override 按 default_case 执行，导致“界面显示关、实际按开执行”。
 * 这里锁定“缺键 → default_case”的统一语义，以及按有效值递归补齐缺失子选项的行为。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { OptionDefinition, OptionValue } from '../src/types/interface.ts';
import { initializeAllOptionValues } from '../src/stores/helpers.ts';
import { getSelectedCasesWithOptions } from '../src/utils/optionHelpers.ts';
import {
  fillMissingOptionValues,
  resolveOptionCase,
  resolveOptionValue,
} from '../src/utils/optionValues.ts';

const switchDef = (defaultCase?: string): OptionDefinition => ({
  type: 'switch',
  cases: [{ name: 'Yes' }, { name: 'No' }],
  ...(defaultCase ? { default_case: defaultCase } : {}),
});

/** 带 pipeline_override 的 switch，用于检查 override 实际选中的 case */
const switchWithOverrides = (defaultCase?: string): OptionDefinition => ({
  type: 'switch',
  cases: [
    { name: 'Yes', pipeline_override: { Node: { enabled: true } } },
    { name: 'No', pipeline_override: { Node: { enabled: false } } },
  ],
  ...(defaultCase ? { default_case: defaultCase } : {}),
});

const selectDef: OptionDefinition = {
  cases: [{ name: 'A' }, { name: 'B' }],
  default_case: 'B',
};

test('resolveOptionValue：default_case 为 Yes / No / 缺失三种情况', () => {
  assert.deepEqual(resolveOptionValue(switchDef('Yes')), { type: 'switch', value: true });
  assert.deepEqual(resolveOptionValue(switchDef('No')), { type: 'switch', value: false });

  // 缺失 default_case 时沿用 cases[0]，与 createDefaultOptionValue 的既有行为一致
  assert.deepEqual(resolveOptionValue(switchDef()), { type: 'switch', value: true });
  assert.deepEqual(
    resolveOptionValue({ type: 'switch', cases: [{ name: 'No' }, { name: 'Yes' }] }),
    { type: 'switch', value: false },
  );

  // select 的缺键行为本就按 default_case，这里一并锁定
  assert.deepEqual(resolveOptionValue(selectDef), { type: 'select', caseName: 'B' });
});

test('resolveOptionValue：saved.type 与定义类型不符时回退默认值', () => {
  assert.deepEqual(resolveOptionValue(switchDef('Yes'), { type: 'select', caseName: 'No' }), {
    type: 'switch',
    value: true,
  });
  assert.deepEqual(resolveOptionValue(selectDef, { type: 'switch', value: true }), {
    type: 'select',
    caseName: 'B',
  });

  // 类型一致则保留保存值（即使与默认值不同）
  assert.deepEqual(resolveOptionValue(switchDef('Yes'), { type: 'switch', value: false }), {
    type: 'switch',
    value: false,
  });
});

test('一致性：switch 的三态取值与 override 选中的 case 始终一致', () => {
  // collectOptionOverrides 与 OptionEditor 都通过 resolveOptionCase 选 case，
  // 因此这里验证 resolveOptionValue 的布尔值与 resolveOptionCase 的结果一一对应。
  const savedValues: (OptionValue | undefined)[] = [
    undefined, // 配置里缺这个键
    { type: 'switch', value: true },
    { type: 'switch', value: false },
  ];

  for (const def of [switchWithOverrides('Yes'), switchWithOverrides('No')]) {
    for (const savedValue of savedValues) {
      const resolved = resolveOptionValue(def, savedValue);
      assert.equal(resolved.type, 'switch');
      const isChecked = resolved.type === 'switch' ? resolved.value : false;

      const caseDef = resolveOptionCase(def, savedValue);
      assert.ok(caseDef, 'switch 必须能解析出 case');
      assert.equal(caseDef.name, isChecked ? 'Yes' : 'No');

      // 该 case 的 pipeline_override 就是运行日志里会出现的 enabled 值
      const override = caseDef.pipeline_override as { Node: { enabled: boolean } } | undefined;
      assert.equal(override?.Node.enabled, isChecked);
    }
  }
});

/** 父子孙三层选项：用于验证按“有效值”递归下钻 */
const nestedOptions: Record<string, OptionDefinition> = {
  Parent: {
    type: 'switch',
    cases: [{ name: 'Yes', option: ['Child'] }, { name: 'No' }],
    default_case: 'Yes',
  },
  Child: {
    type: 'switch',
    cases: [{ name: 'Yes', option: ['Grandchild'] }, { name: 'No' }],
    default_case: 'Yes',
  },
  Grandchild: {
    type: 'select',
    cases: [{ name: 'A' }, { name: 'B' }],
    default_case: 'B',
  },
};

test('fillMissingOptionValues：父存 true、子缺时补默认值，并递归到孙项', () => {
  const existing: Record<string, OptionValue> = { Parent: { type: 'switch', value: true } };

  const filled = fillMissingOptionValues(['Parent'], nestedOptions, existing);

  assert.equal(filled, existing, '就地补全并返回同一对象');
  assert.deepEqual(existing, {
    Parent: { type: 'switch', value: true },
    Child: { type: 'switch', value: true },
    Grandchild: { type: 'select', caseName: 'B' },
  });
});

test('fillMissingOptionValues：父存 false 且 No case 无 option 时不下钻', () => {
  const existing: Record<string, OptionValue> = { Parent: { type: 'switch', value: false } };

  fillMissingOptionValues(['Parent'], nestedOptions, existing);

  assert.deepEqual(existing, { Parent: { type: 'switch', value: false } });
  assert.equal('Child' in existing, false);
});

test('fillMissingOptionValues：已有有效值不覆盖，失效值回退默认值', () => {
  const defs: Record<string, OptionDefinition> = {
    Keep: { type: 'switch', cases: [{ name: 'Yes' }, { name: 'No' }], default_case: 'No' },
    Broken: { type: 'switch', cases: [{ name: 'Yes' }, { name: 'No' }], default_case: 'Yes' },
  };
  const existing: Record<string, OptionValue> = {
    // 与 default_case 不同，但属于用户的有效选择，必须保留
    Keep: { type: 'switch', value: true },
    // 类型已失效，按默认值回退
    Broken: { type: 'select', caseName: 'A' },
  };

  fillMissingOptionValues(['Keep', 'Broken'], defs, existing);

  assert.deepEqual(existing, {
    Keep: { type: 'switch', value: true },
    Broken: { type: 'switch', value: true },
  });
});

test('fillMissingOptionValues：选项定义循环引用时不会死循环', () => {
  const cyclicOptions: Record<string, OptionDefinition> = {
    A: {
      type: 'switch',
      cases: [{ name: 'Yes', option: ['B'] }, { name: 'No' }],
      default_case: 'Yes',
    },
    B: {
      type: 'switch',
      cases: [{ name: 'Yes', option: ['A'] }, { name: 'No' }],
      default_case: 'Yes',
    },
  };
  const existing: Record<string, OptionValue> = {};

  fillMissingOptionValues(['A'], cyclicOptions, existing);

  assert.deepEqual(existing, {
    A: { type: 'switch', value: true },
    B: { type: 'switch', value: true },
  });
});

test('initializeAllOptionValues：新建任务仍输出整套默认值（语义不变）', () => {
  const defs: Record<string, OptionDefinition> = {
    ...nestedOptions,
    // Parent 默认 No：只沿默认值下钻，因此不产生 Child / Grandchild
    Parent: {
      type: 'switch',
      cases: [{ name: 'Yes', option: ['Child'] }, { name: 'No' }],
      default_case: 'No',
    },
    Name: { type: 'input', inputs: [{ name: 'text', default: 'hello' }] },
  };

  assert.deepEqual(initializeAllOptionValues(['Parent', 'Name'], defs), {
    Parent: { type: 'switch', value: false },
    Name: { type: 'input', values: { text: 'hello' } },
  });

  // 默认 Yes 时沿默认值递归到孙项
  assert.deepEqual(initializeAllOptionValues(['Parent'], nestedOptions), {
    Parent: { type: 'switch', value: true },
    Child: { type: 'switch', value: true },
    Grandchild: { type: 'select', caseName: 'B' },
  });
});

test('回归 #8116：旧配置缺新增的地区「使用刻写券」子开关时，按有效值补齐默认并保持 UI 与 override 一致', () => {
  const options: Record<string, OptionDefinition> = {
    AutoEssenceMenu: {
      type: 'select',
      cases: [
        { name: 'Random', option: ['AutoEssenceObtainMode'] },
        {
          name: 'Location',
          option: ['AutoEssenceSelectLocation', 'AutoEssenceObtainModeClaimOnly'],
        },
      ],
      default_case: 'Random',
    },
    AutoEssenceObtainMode: {
      type: 'select',
      cases: [{ name: 'ObtainScaling2' }],
      default_case: 'ObtainScaling2',
    },
    AutoEssenceObtainModeClaimOnly: {
      type: 'select',
      cases: [{ name: 'ObtainScaling2' }],
      default_case: 'ObtainScaling2',
    },
    AutoEssenceSelectLocation: {
      type: 'select',
      cases: [
        { name: 'VFTheHub', option: ['AutoEssenceUseEngraveTicket_VFTheHub'] },
        { name: 'WLYinglungPass', option: ['AutoEssenceUseEngraveTicket_WLYinglungPass'] },
      ],
      default_case: 'VFTheHub',
    },
    AutoEssenceUseEngraveTicket_VFTheHub: {
      type: 'switch',
      cases: [{ name: 'Yes' }, { name: 'No' }],
      default_case: 'Yes',
    },
    AutoEssenceUseEngraveTicket_WLYinglungPass: {
      type: 'switch',
      cases: [
        {
          name: 'Yes',
          option: ['AutoEssenceLocationSlot1'],
          pipeline_override: {
            AutoEssenceChooseOverrideOff: { enabled: false },
            AutoEssenceChooseOverrideOn: { enabled: true },
          },
        },
        {
          name: 'No',
          pipeline_override: {
            AutoEssenceChooseOverrideOff: { enabled: true },
            AutoEssenceChooseOverrideOn: { enabled: false },
          },
        },
      ],
      default_case: 'Yes',
    },
    AutoEssenceLocationSlot1: {
      type: 'checkbox',
      cases: [{ name: 's1_2' }],
      default_case: ['s1_2'],
    },
  };

  // v3.6.0 之前保存的配置：仍停在 Random 以外的 Location 分支、地区为应龙关，
  // 但当时还没有「使用刻写券」这个子开关，配置里没有该键。
  const saved: Record<string, OptionValue> = {
    AutoEssenceMenu: { type: 'select', caseName: 'Location' },
    AutoEssenceSelectLocation: { type: 'select', caseName: 'WLYinglungPass' },
    AutoEssenceLocationSlot1: { type: 'checkbox', caseNames: ['s1_2'] },
  };

  fillMissingOptionValues(['AutoEssenceMenu'], options, saved);

  // 缺失的子开关按默认值补上，其他缺失的 Location 分支子项也一并补齐
  assert.deepEqual(saved.AutoEssenceUseEngraveTicket_WLYinglungPass, {
    type: 'switch',
    value: true,
  });
  assert.deepEqual(saved.AutoEssenceObtainModeClaimOnly, {
    type: 'select',
    caseName: 'ObtainScaling2',
  });

  // 补齐后 UI 展示与 override 选中的 case 同源：都走 Yes（默认开启）
  const ticketDef = options.AutoEssenceUseEngraveTicket_WLYinglungPass;
  const ticketValue = saved.AutoEssenceUseEngraveTicket_WLYinglungPass;
  assert.equal(getSelectedCasesWithOptions(ticketDef, ticketValue)[0]?.name, 'Yes');
  assert.equal(resolveOptionCase(ticketDef, ticketValue)?.name, 'Yes');

  // 用户明确关闭后保留 false，UI 与 override 都走 No
  saved.AutoEssenceUseEngraveTicket_WLYinglungPass = { type: 'switch', value: false };
  fillMissingOptionValues(['AutoEssenceMenu'], options, saved);
  assert.deepEqual(saved.AutoEssenceUseEngraveTicket_WLYinglungPass, {
    type: 'switch',
    value: false,
  });
  assert.equal(
    getSelectedCasesWithOptions(ticketDef, saved.AutoEssenceUseEngraveTicket_WLYinglungPass).length,
    0,
  );
  assert.equal(
    resolveOptionCase(ticketDef, saved.AutoEssenceUseEngraveTicket_WLYinglungPass)?.name,
    'No',
  );
});
