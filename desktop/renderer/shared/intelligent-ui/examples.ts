import { t } from '../locales/examples';
export const demoSource = JSON.stringify(
  {
    version: 1,
    title: t('teamBudgetCalculator'),
    state: { seats: 8, plan: t('standard'), annual: false },
    body: [
      { id: 'intro', type: 'text', value: t('teamBudgetHint') },
      {
        id: 'seats',
        type: 'slider',
        label: t('teamSize'),
        bind: 'seats',
        min: 1,
        max: 50,
        step: 1,
      },
      {
        id: 'plan',
        type: 'select',
        label: t('plan'),
        bind: 'plan',
        options: [t('standard'), t('pro')],
      },
      { id: 'annual', type: 'toggle', label: t('annualBilling20Off'), bind: 'annual' },
      {
        id: 'total',
        type: 'metric',
        label: t('monthlyCostCny'),
        value: {
          op: 'round',
          args: [
            {
              op: 'mul',
              args: [
                { state: 'seats' },
                {
                  op: 'if',
                  args: [{ op: 'eq', args: [{ state: 'plan' }, t('standard')] }, 29, 59],
                },
                { op: 'if', args: [{ state: 'annual' }, 0.8, 1] },
              ],
            },
          ],
        },
      },
      {
        id: 'comparison',
        type: 'chart',
        label: t('monthlyCostsBeforeDiscounts'),
        columns: [t('plan'), t('cost')],
        rows: [
          [t('standard'), { op: 'mul', args: [{ state: 'seats' }, 29] }],
          [t('pro'), { op: 'mul', args: [{ state: 'seats' }, 59] }],
        ],
      },
      { id: 'reset', type: 'button', label: t('resetDefaults'), action: 'reset' },
    ],
  },
  null,
  2,
);
