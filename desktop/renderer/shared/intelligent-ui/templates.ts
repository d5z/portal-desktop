import { t } from '../locales/examples';
import {
  wardrobe,
  roadtrip,
  retirement,
  gdp,
  clt,
  monty,
  photography,
  itemizedBill,
  arcade,
} from './scenarios';
import type { UIDocument, Expr } from './runtime';
const state = (key: string): Expr => ({ state: key });
const op = (name: string, ...args: Expr[]): Expr => ({ op: name, args });
export const bicycle: UIDocument = {
  version: 1,
  title: t('bicycleTitle'),
  state: { part: 'all', explode: 0 },
  body: [
    {
      id: 'bike',
      type: 'diagram',
      asset: 'bicycle',
      label: t('fiveSystemsWorkingTogether'),
      bind: 'part',
      explodeBind: 'explode',
    },
    {
      id: 'follow',
      type: 'button',
      label: t('exploreThisPart'),
      action: 'continue',
      value: t('explainTheBicyclePartISelected'),
    },
  ],
};
const mealFactor = op(
  'if',
  op('eq', state('appetite'), t('light')),
  0.8,
  op('if', op('eq', state('appetite'), t('hearty')), 1.25, 1),
);
const mealAmount = (grams: number) =>
  op('concat', op('round', op('mul', state('guests'), grams, mealFactor)), t('grams'));
export const meal: UIDocument = {
  version: 1,
  title: t('aWeekendAtTheTable'),
  state: { guests: 6, appetite: t('regular') },
  body: [
    {
      id: 'intro',
      type: 'hero',
      label: t('aWeekendAtTheTable'),
      meta: t('weekendTableDinnerAt1800'),
      value: t('menuIntro'),
    },
    {
      id: 'summary',
      type: 'grid',
      variant: 'three',
      children: [
        {
          id: 'people',
          type: 'metric',
          label: t('guestCount'),
          value: state('guests'),
          unit: t('guests'),
          appearance: { surface: 'soft', size: 'small' },
        },
        {
          id: 'meat',
          type: 'metric',
          label: t('chickenToBuy'),
          value: op('fixed', op('mul', state('guests'), 0.25, mealFactor), 2),
          unit: 'kg',
          appearance: { surface: 'soft', size: 'small' },
        },
        {
          id: 'duration',
          type: 'metric',
          label: t('timeAtTheTable'),
          value: 2,
          unit: t('hours'),
          appearance: { surface: 'soft', size: 'small' },
        },
      ],
    },
    {
      id: 'controls',
      type: 'card',
      label: t('customizeDinner'),
      children: [
        {
          id: 'guests',
          type: 'stepper',
          label: t('diners'),
          bind: 'guests',
          min: 1,
          max: 20,
          range: true,
        },
        {
          id: 'appetite',
          type: 'segmented',
          label: t('portionSize'),
          bind: 'appetite',
          options: [t('light'), t('regular'), t('hearty')],
          variant: 'quiet',
        },
        {
          id: 'control-note',
          type: 'text',
          value: t('portionHint'),
          appearance: { size: 'small', emphasis: 'muted' },
        },
      ],
    },
    {
      id: 'menu',
      type: 'section',
      label: t('tonightsMenu'),
      children: [
        {
          id: 'menu-grid',
          type: 'grid',
          children: [
            {
              id: 'main',
              type: 'media',
              label: t('lemonHerbRoastChicken'),
              value: t('mainServeFamilyStyleWithRosemary'),
            },
            {
              id: 'side',
              type: 'media',
              label: t('rosemaryRoastPotatoes'),
              value: t('sideGoldenAndCrispWithPan'),
            },
            {
              id: 'veg',
              type: 'media',
              label: t('seasonalGreensAndSalad'),
              value: t('sideDressTheGreensJustBefore'),
            },
            { id: 'dessert', type: 'media', label: t('fruitAndHotTea'), value: t('mealDessert') },
          ],
        },
      ],
    },
    {
      id: 'shopping',
      type: 'checklist',
      label: t('shoppingList'),
      description: t('shoppingHint'),
      copyable: true,
      appearance: { surface: 'outline' },
      items: [
        {
          id: 'chicken',
          label: t('chicken'),
          group: t('main'),
          description: t('lemonHerbRoastChicken'),
          value: mealAmount(250),
        },
        {
          id: 'potatoes',
          label: t('potatoes'),
          group: t('sidesAndFruit'),
          description: t('rosemaryRoastPotatoes'),
          value: mealAmount(200),
        },
        {
          id: 'vegetables',
          label: t('seasonalVegetables'),
          group: t('sidesAndFruit'),
          value: mealAmount(150),
        },
        {
          id: 'fruit',
          label: t('seasonalFruit'),
          group: t('sidesAndFruit'),
          value: mealAmount(100),
        },
        {
          id: 'pantry',
          label: t('seasoningsAndHerbs'),
          group: t('pantry'),
          description: t('lemonGarlicRosemaryOliveOilSalt'),
          value: t('restockAsNeeded'),
        },
      ],
    },
    {
      id: 'steps',
      type: 'timeline',
      label: t('aRelaxedDinnerSchedule'),
      checkable: false,
      appearance: { surface: 'outline' },
      items: [
        {
          id: 'shop',
          time: t('dayBefore'),
          label: t('confirmAndShop'),
          description: t('checkDietaryNeeds'),
        },
        {
          id: 'prep',
          time: t('afternoon'),
          label: t('prepAndSetTheTable'),
          description: t('marinateChickenInTheFridgeWash'),
        },
        {
          id: 'cook',
          time: t('beforeDinner'),
          label: t('cookAndPlate'),
          description: t('followTheRoastingScheduleCheckThat'),
        },
        {
          id: 'serve',
          time: '18:00',
          label: t('dinnerTogether'),
          description: t('serveFamilyStyleAndSetOut'),
        },
      ],
    },
    { id: 'tips', type: 'callout', label: t('hostBreak'), value: t('ovenSchedule') },
    {
      id: 'follow',
      type: 'button',
      variant: 'primary',
      action: 'continue',
      label: t('refineRecipeAndBudget'),
      value: t('adjustTheRecipeAndShoppingBudget'),
    },
  ],
};
export const bill: UIDocument = {
  version: 1,
  title: t('splitTheBill'),
  state: { total: 268, people: 4, tip: 0 },
  body: [
    {
      id: 'fields',
      type: 'row',
      children: [
        {
          id: 'total',
          type: 'number',
          label: t('billTotalCny'),
          bind: 'total',
          min: 0,
          max: 100000,
          step: 0.01,
        },
        {
          id: 'people',
          type: 'number',
          label: t('people'),
          bind: 'people',
          min: 1,
          max: 100,
          step: 1,
        },
      ],
    },
    { id: 'tip', type: 'slider', label: t('extraCharges'), bind: 'tip', min: 0, max: 30 },
    {
      id: 'each',
      type: 'metric',
      label: t('perPersonCnyTwoDecimals'),
      value: op(
        'fixed',
        op(
          'div',
          op('round', op('mul', state('total'), op('add', 100, state('tip')))),
          op('mul', state('people'), 100),
        ),
        2,
      ),
    },
    { id: 'note', type: 'text', value: t('splitHint') },
  ],
};
const future = (years: number): Expr =>
  op(
    'round',
    op('mul', state('principal'), op('pow', op('add', 1, op('div', state('rate'), 100)), years)),
  );
export const savings: UIDocument = {
  version: 1,
  title: t('watchSavingsGrow'),
  state: { principal: 10000, rate: 3 },
  body: [
    { id: 'intro', type: 'text', value: t('growthHint') },
    {
      id: 'inputs',
      type: 'row',
      children: [
        {
          id: 'principal',
          type: 'number',
          label: t('startingAmountCny'),
          bind: 'principal',
          min: 0,
          max: 10000000,
          step: 100,
        },
        {
          id: 'rate',
          type: 'slider',
          label: t('assumedAnnualGrowth'),
          bind: 'rate',
          min: 0,
          max: 10,
          step: 0.1,
        },
      ],
    },
    {
      id: 'growth',
      type: 'chart',
      variant: 'line',
      label: t('exampleBalanceOverTenYears'),
      columns: [t('year'), t('amount')],
      rows: Array.from({ length: 11 }, (_, i) => [t('yearI', { i }), future(i)]),
    },
    { id: 'result', type: 'metric', label: t('exampleBalanceInYearTenCny'), value: future(10) },
  ],
};
export const simulation: UIDocument = {
  version: 1,
  title: t('watchAPendulumSwing'),
  state: {},
  body: [
    {
      id: 'pendulum',
      type: 'app',
      label: t('pendulumSimulation'),
      code: `
let time=0, speed=typeof ui.state.speed==='number'?ui.state.speed:1;
function draw(){
 const x=200+110*Math.sin(time*speed), y=65+Math.sqrt(180*180-(x-200)*(x-200));
 ui.render({version:1,title:${JSON.stringify(t('pendulumSimulation'))},state:{speed,part:'all'},body:[
 {id:'speed',type:'slider',label:${JSON.stringify(t('playbackSpeed'))},bind:'speed',min:.2,max:3,step:.1},
 {id:'scene',type:'diagram',label:${JSON.stringify(t('idealizedMotion'))},bind:'part',width:400,height:300,parts:[],shapes:[{type:'line',x:200,y:65,x2:x,y2:y},{type:'circle',x,y,r:18},{type:'circle',x:200,y:65,r:4}]},
 {id:'note',type:'text',value:${JSON.stringify(t('thisIllustrationShowsMotionWithSimplified'))}}]});
}
ui.onEvent(e=>{if(e.key==='speed'){speed=e.value;ui.save({speed});draw();}});
ui.onTick(t=>{time=t;draw();});draw();`,
    },
  ],
};
export const game: UIDocument = {
  version: 1,
  title: t('playTicTacToeTogether'),
  state: {},
  body: [
    {
      id: 'game',
      type: 'app',
      code: `
let board=typeof ui.state.board==='string'&&/^[XO_]{9}$/.test(ui.state.board)?ui.state.board.split(''):Array(9).fill('_');
let turn=ui.state.turn==='O'?'O':'X';
function winner(){for(const line of [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]])if(board[line[0]]!=='_'&&line.every(i=>board[i]===board[line[0]]))return board[line[0]];return '';}
function draw(){const won=winner();ui.render({version:1,title:${JSON.stringify(t('ticTacToeTwoPlayers'))},state:{board:board.join(''),turn},body:[{id:'status',type:'text',value:won?won+${JSON.stringify(t('wins'))}:board.includes('_')?${JSON.stringify(t('turn'))}+turn:${JSON.stringify(t('draw'))}},...[0,1,2].map(r=>({id:'row'+r,type:'row',children:[0,1,2].map(c=>({id:'cell'+(r*3+c),type:'button',action:'event',label:board[r*3+c]==='_'?${JSON.stringify(t('boardCell', { number: '{number}' }))}.replace('{number}',r*3+c+1):board[r*3+c]}))})),{id:'restart',type:'button',action:'event',label:${JSON.stringify(t('restart'))}}]});}
ui.onEvent(e=>{if(e.key==='restart'){board=Array(9).fill('_');turn='X';}else{const i=Number(e.key.replace('cell',''));if(!Number.isInteger(i)||i<0||i>8||board[i]!=='_'||winner())return;board[i]=turn;turn=turn==='X'?'O':'X';}ui.save({board:board.join(''),turn});draw();});draw();
`,
    },
  ],
};
export const templates = {
  bicycle,
  meal,
  wardrobe,
  roadtrip,
  retirement,
  itemizedBill,
  clt,
  gdp,
  photography,
  monty,
  arcade,
  bill,
  savings,
  simulation,
  game,
};
export function toUIStream(doc: UIDocument): string {
  return [
    JSON.stringify({ op: 'begin', version: 2, title: doc.title }),
    ...Object.entries(doc.state).map(([key, initial]) =>
      JSON.stringify({ op: 'state', key, initial }),
    ),
    ...doc.body.map((node) => JSON.stringify({ op: 'node', node })),
    JSON.stringify({ op: 'commit' }),
  ].join('\n');
}
