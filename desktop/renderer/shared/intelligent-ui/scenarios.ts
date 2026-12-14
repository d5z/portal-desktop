import { t } from '../locales/examples';
import { t as commonText } from '../locales/common';
import type { UIDocument, Expr } from './runtime';
const s = (state: string): Expr => ({ state });
const e = (op: string, ...args: Expr[]): Expr => ({ op, args });
const app = (title: string, code: string): UIDocument => ({
  version: 1,
  title,
  state: {},
  body: [{ id: 'experience', type: 'app', label: title, code }],
});

export const wardrobe: UIDocument = {
  version: 1,
  title: t('packLightAWeekOfOutfits'),
  state: {
    occasion: 'city',
    season: t('warm'),
    dress: false,
    shirt: false,
    trousers: false,
    shoes: false,
  },
  body: [
    { id: 'intro', type: 'text', value: t('wardrobeIntro') },
    {
      id: 'season',
      type: 'segmented',
      label: t('weather'),
      bind: 'season',
      options: [t('warm'), t('cool')],
    },
    {
      id: 'weather',
      type: 'text',
      value: e(
        'if',
        e('eq', s('season'), t('cool')),
        t('addAKnitOrLightJacket'),
        t('chooseBreathableShirtsAndLightweightBottoms'),
      ),
    },
    {
      id: 'outfits',
      type: 'tabs',
      label: t('occasion'),
      bind: 'occasion',
      children: [
        {
          id: 'city',
          type: 'section',
          label: t('cityWalk'),
          children: [
            {
              id: 'city-look',
              type: 'grid',
              children: [
                {
                  id: 'city-top',
                  type: 'media',
                  label: t('whiteShirtLinenTrousers'),
                  value: t('wardrobeNeutralColors'),
                },
                {
                  id: 'city-shoe',
                  type: 'media',
                  label: t('walkingShoesCrossbodyBag'),
                  value: t('chooseComfortableShoesForLongWalks'),
                },
              ],
            },
          ],
        },
        {
          id: 'dinner',
          type: 'section',
          label: t('dinnerParty'),
          children: [
            {
              id: 'dinner-look',
              type: 'media',
              label: t('dressSmallHandbag'),
              value: t('varyTheEarringsWithTheSame'),
            },
          ],
        },
        {
          id: 'wedding',
          type: 'section',
          label: t('wedding'),
          children: [
            {
              id: 'wedding-look',
              type: 'media',
              label: t('formalwearDressShoes'),
              value: t('checkTheInvitationsDressCodeBefore'),
            },
          ],
        },
      ],
    },
    {
      id: 'packing',
      type: 'checklist',
      label: t('packingList'),
      items: [
        { id: 'dress', label: t('dressesAndFormalwear'), bind: 'dress' },
        { id: 'shirt', label: t('shirtsAndLayers'), bind: 'shirt' },
        { id: 'trousers', label: t('trousersAndEverydayBottoms'), bind: 'trousers' },
        { id: 'shoes', label: t('walkingAndDressShoes'), bind: 'shoes' },
      ],
    },
    {
      id: 'personalize',
      type: 'button',
      action: 'continue',
      label: t('adaptOutfitsToMyTrip'),
      value: t('wardrobeRefinement'),
    },
  ],
};

export const roadtrip: UIDocument = {
  version: 1,
  title: t('coastToMountainsThreeDays'),
  state: {},
  body: [
    { id: 'intro', type: 'text', value: t('tripIntro') },
    {
      id: 'itinerary',
      type: 'timeline',
      label: t('dailyPlan'),
      checkable: false,
      items: [
        {
          id: 'portland',
          time: t('day1'),
          label: t('portland'),
          description: t('cityWalkDetails'),
        },
        { id: 'coast', time: t('day2'), label: t('cannonBeach'), description: t('beachWalk') },
        { id: 'hood', time: t('day3'), label: t('hoodRiver'), description: t('mountainTrip') },
      ],
    },
    {
      id: 'budget',
      type: 'facts',
      label: t('checkBeforePlanning'),
      rows: [
        [t('lodging'), t('bookEachStopAndConfirmParking')],
        [t('transport'), t('checkActualRoutesDistancesAndDriving')],
        [t('flexibility'), t('leaveRoomForChangesEachDay')],
      ],
    },
    {
      id: 'pack',
      type: 'checklist',
      label: t('beforeDeparture'),
      items: [
        { id: 'car', label: t('checkTheVehicleAndRentalTerms') },
        { id: 'stay', label: t('confirmLodgingAndCancellationPolicies') },
        { id: 'weather', label: t('checkWeatherAndRoadConditions') },
      ],
    },
    {
      id: 'continue',
      type: 'button',
      label: t('refineItinerary'),
      action: 'continue',
      value: t('refineThisWrittenItinerarySeparateConfirmed'),
    },
  ],
};

export const retirement = app(
  t('monthlySavingOverTime'),
  `
let monthly=Number(ui.state.monthly??500), years=Number(ui.state.years??25), rate=Number(ui.state.rate??5);
function total(y){const r=rate/1200,n=y*12;return r===0?monthly*n:monthly*Math.expm1(n*Math.log1p(r))/r;}
function draw(){const contribution=monthly*years*12, amount=total(years);ui.render({version:1,title:${JSON.stringify(t('savingsGrowthExample'))},state:{monthly,years,rate},body:[
{id:'result',type:'metric',label:years+${JSON.stringify(t('yearBalance'))},value:Math.round(amount)},
{id:'composition',type:'breakdown',label:${JSON.stringify(t('contributionsAndGrowthCny'))},rows:[[${JSON.stringify(t('totalContributions'))},contribution],[${JSON.stringify(t('assumedGrowth'))},Math.round(amount-contribution)]]},
{id:'monthly',type:'slider',label:${JSON.stringify(t('monthlyContributionCny'))},bind:'monthly',min:0,max:10000,step:100},
{id:'years',type:'slider',label:${JSON.stringify(t('yearsOfSaving'))},bind:'years',min:1,max:45,step:1},
{id:'rate',type:'slider',label:${JSON.stringify(t('assumedAnnualGrowth'))},bind:'rate',min:0,max:12,step:.5},
{id:'trend',type:'chart',variant:'line',label:${JSON.stringify(t('yearByYear'))},columns:[${JSON.stringify(t('yearUnit'))},${JSON.stringify(t('cny'))}],rows:Array.from({length:years+1},(_,i)=>[String(i),Math.round(total(i))])},
{id:'note',type:'text',value:${JSON.stringify(t('savingsHint'))}}]});}
ui.onEvent(({key,value})=>{if(key==='monthly')monthly=value;if(key==='years')years=value;if(key==='rate')rate=value;ui.save({monthly,years,rate});draw();});draw();
`,
);

export const gdp: UIDocument = {
  version: 1,
  title: t('gdpUnderstandingSpending'),
  state: { c: 60, i: 20, g: 25, x: 15, m: 20 },
  body: [
    { id: 'intro', type: 'text', value: t('gdpIntro') },
    {
      id: 'workspace',
      type: 'split',
      appearance: { ratio: 'wide-left', gap: 'large' },
      children: [
        {
          id: 'results',
          type: 'box',
          appearance: { gap: 'large' },
          children: [
            { id: 'tag', type: 'badge', value: t('expenditureApproachLiveCalculation') },
            {
              id: 'total',
              type: 'metric',
              label: t('exampleGdp'),
              appearance: { surface: 'plain', size: 'large', emphasis: 'strong' },
              value: e('sub', e('add', s('c'), s('i'), s('g'), s('x')), s('m')),
            },
            {
              id: 'chart',
              type: 'chart',
              label: t('contributionsToGdp'),
              columns: [t('item'), t('value')],
              rows: [
                [t('consumption'), s('c')],
                [t('investment'), s('i')],
                [t('governmentSpending'), s('g')],
                [t('exports'), s('x')],
                [t('lessImports'), e('mul', s('m'), -1)],
              ],
            },
            {
              id: 'imports',
              type: 'text',
              when: e('gt', s('m'), s('x')),
              appearance: { surface: 'soft', size: 'small' },
              value: t('importsHint'),
            },
          ],
        },
        {
          id: 'controls',
          type: 'box',
          appearance: { surface: 'soft', density: 'normal', gap: 'medium' },
          children: [
            { id: 'controls-title', type: 'heading', label: t('adjustSpending') },
            ...(['c', 'i', 'g', 'x', 'm'] as const).map((key, i) => ({
              id: key,
              type: 'slider' as const,
              label: [
                t('consumption'),
                t('investment'),
                t('governmentSpending'),
                t('exports'),
                t('imports'),
              ][i],
              bind: key,
              min: 0,
              max: 100,
            })),
            {
              id: 'balanced',
              type: 'button',
              label: t('balanceImportsAndExports'),
              action: 'set',
              changes: { m: s('x') },
            },
            { id: 'reset', type: 'button', label: t('restoreExample'), action: 'reset' },
          ],
        },
      ],
    },
    { id: 'why', type: 'text', value: t('gdpHint') },
  ],
};

export const clt = app(
  t('centralLimitTheoremTrySampling'),
  `
let n=Number(ui.state.n??5), means=[];
function draw(){const bins=Array(10).fill(0);means.forEach(v=>bins[Math.min(9,Math.floor(v*10))]++);ui.render({version:1,title:${JSON.stringify(t('distributionOfSampleMeans'))},state:{n},body:[
{id:'intro',type:'text',value:${JSON.stringify(t('samplingIntro'))}},
{id:'n',type:'stepper',label:${JSON.stringify(t('sampleSizePerGroup'))},bind:'n',min:1,max:50},
{id:'sample',type:'button',action:'event',label:${JSON.stringify(t('sample100Groups'))}},
{id:'count',type:'metric',label:${JSON.stringify(t('groupsSampled'))},value:means.length},
{id:'distribution',type:'chart',label:${JSON.stringify(t('frequencyOfSampleMeans'))},columns:[${JSON.stringify(t('interval'))},${JSON.stringify(t('groups'))}],rows:bins.map((v,i)=>[(i/10).toFixed(1)+'–'+((i+1)/10).toFixed(1),v])},
{id:'reset',type:'button',action:'event',label:${JSON.stringify(t('clearSamples'))}},
{id:'note',type:'text',value:${JSON.stringify(t('samplingHint'))}}]});}
ui.onEvent(({key,value})=>{if(key==='n'){n=value;means=[];ui.save({n});}if(key==='sample'){if(means.length>=5000)means=[];for(let k=0;k<100;k++){let sum=0;for(let j=0;j<n;j++)sum+=Math.random();means.push(sum/n);}}if(key==='reset')means=[];draw();});draw();
`,
);

export const monty = app(
  t('threeDoorsStayOrSwitch'),
  `
let choice=-1,opened=-1,prize=Math.floor(Math.random()*3),result='',trials=0,stay=0,swap=0;
function draw(){ui.render({version:1,title:${JSON.stringify(t('montyHallExperiment'))},state:{},body:[
{id:'intro',type:'text',value:${JSON.stringify(t('montyIntro'))}},
{id:'doors',type:'grid',variant:'three',children:[0,1,2].map(i=>({id:'door'+i,type:'button',action:'event',label:result?(i===prize?${JSON.stringify(t('prize'))}:${JSON.stringify(t('empty'))})+' · '+(i+1):i===opened?${JSON.stringify(t('openedEmpty'))}:(i===choice?${JSON.stringify(t('selected'))}:${JSON.stringify(t('door'))})+(i+1)}))},
{id:'status',type:'text',value:result|| (choice<0?${JSON.stringify(t('chooseADoor'))}:${JSON.stringify(t('theHostOpenedAnEmptyDoor'))})},
{id:'stay',type:'button',action:'event',label:${JSON.stringify(t('stay'))}},
{id:'swap',type:'button',action:'event',label:${JSON.stringify(t('switch'))}},
{id:'again',type:'button',action:'event',label:${JSON.stringify(t('playAgain'))}},
{id:'simulate',type:'button',action:'event',label:${JSON.stringify(t('simulate1000Trials'))}},
{id:'stats',type:'facts',label:${JSON.stringify(t('simulationResults'))},rows:[[${JSON.stringify(t('trials'))},trials],[${JSON.stringify(t('winsByStaying'))},stay],[${JSON.stringify(t('winsBySwitching'))},swap]]},
{id:'explain',type:'text',value:${JSON.stringify(t('montyHint'))}}]});}
ui.onEvent(({key})=>{if(key.startsWith('door')&&choice<0){choice=Number(key.slice(4));const empty=[0,1,2].filter(i=>i!==choice&&i!==prize);opened=empty[Math.floor(Math.random()*empty.length)];}if((key==='stay'||key==='swap')&&choice>=0&&!result){const final=key==='stay'?choice:[0,1,2].find(i=>i!==choice&&i!==opened);result=final===prize?${JSON.stringify(t('youWonThePrize'))}:${JSON.stringify(t('emptyThisTime'))};}if(key==='again'){choice=-1;opened=-1;prize=Math.floor(Math.random()*3);result='';}if(key==='simulate'){for(let i=0;i<1000;i++){const hit=Math.floor(Math.random()*3)===0;stay+=hit?1:0;swap+=hit?0:1;}trials+=1000;}draw();});draw();
`,
);

export const photography = app(
  t('dronePhotographyExploreTheView'),
  `
let altitude=Number(ui.state.altitude??60),fov=Number(ui.state.fov??70);
function draw(){const span=2*altitude*Math.tan(fov*Math.PI/360),w=Math.min(260,span);ui.render({version:1,title:${JSON.stringify(t('altitudeAndCoverage'))},state:{altitude,fov,part:'all'},body:[
{id:'scene',type:'diagram',label:${JSON.stringify(t('lookingStraightDownAtFlatGround'))},bind:'part',width:600,height:320,parts:[],shapes:[{type:'line',x:30,y:270,x2:570,y2:270,color:'muted'},{type:'path',d:'M'+(300-w)+' 270 L300 60 L'+(300+w)+' 270 Z',color:'accent'},{type:'line',x:275,y:60,x2:325,y2:60,color:'text',strokeWidth:5},{type:'circle',x:270,y:60,r:12,color:'text'},{type:'circle',x:330,y:60,r:12,color:'text'},{type:'line',x:300,y:80,x2:300,y2:270,color:'muted'}]},
{id:'span',type:'metric',label:${JSON.stringify(t('theoreticalCoverageWidthM'))},value:Math.round(span)},
{id:'height',type:'slider',label:${JSON.stringify(t('cameraHeightAboveGroundMExample'))},bind:'altitude',min:10,max:120,step:5},
{id:'fov',type:'slider',label:${JSON.stringify(t('horizontalFieldOfViewDegrees'))},bind:'fov',min:30,max:100,step:5},
{id:'note',type:'text',value:${JSON.stringify(t('cameraHint'))}}]});}
ui.onEvent(({key,value})=>{if(key==='altitude')altitude=value;if(key==='fov')fov=value;ui.save({altitude,fov});draw();});draw();
`,
);

export const itemizedBill = app(
  t('whoPaysWhat'),
  `
let names=[${JSON.stringify(t('friendA'))},${JSON.stringify(t('friendB'))},${JSON.stringify(t('friendC'))}],items=[{id:0,name:${JSON.stringify(t('main'))},cost:88,who:[true,true,true]},{id:1,name:${JSON.stringify(t('drinks'))},cost:24,who:[true,false,true]}],next=2,tax=0;
try{if(typeof ui.state.saved==='string'){const saved=JSON.parse(ui.state.saved);names=saved.names;items=saved.items;next=saved.next;tax=saved.tax;}}catch{}
function draw(){
const cents=[0,0,0];let unassigned=0;for(const item of items){const amount=Math.round(item.cost*100),who=item.who.map((v,i)=>v?i:-1).filter(i=>i>=0);if(!who.length){unassigned+=amount;continue;}who.forEach((person,i)=>cents[person]+=Math.floor(amount/who.length)+(i<amount%who.length?1:0));}
const base=cents.reduce((a,b)=>a+b,0),taxCents=Math.round(tax*100);const fees=[0,0,0];
if(base){const weights=cents.map((v,i)=>({i,raw:taxCents*v/base}));weights.forEach(v=>fees[v.i]=Math.floor(v.raw));let remaining=taxCents-fees.reduce((a,b)=>a+b,0);weights.sort((a,b)=>(b.raw%1)-(a.raw%1)||a.i-b.i);for(let i=0;i<remaining;i++)fees[weights[i].i]++;}
const state={tax}, body=[{id:'intro',type:'text',value:${JSON.stringify(t('itemizedHint'))}},
{id:'people',type:'grid',variant:'three',children:names.map((name,i)=>{state['name'+i]=name;return {id:'name'+i,type:'input',label:${JSON.stringify(t('diner'))}+(i+1),bind:'name'+i};})}];
for(const item of items){state['dish'+item.id]=item.name;state['cost'+item.id]=item.cost;body.push({id:'item'+item.id,type:'card',label:${JSON.stringify(t('billItem'))},children:[{id:'dish'+item.id,type:'input',label:${JSON.stringify(t('dishName'))},bind:'dish'+item.id},{id:'cost'+item.id,type:'number',label:${JSON.stringify(t('amountCny'))},bind:'cost'+item.id,min:0,max:100000,step:.01},{id:'who'+item.id,type:'row',children:names.map((name,i)=>{const key='who'+item.id+'-'+i;state[key]=item.who[i];return{id:key,type:'toggle',label:name,bind:key};})},{id:'remove'+item.id,type:'button',label:${JSON.stringify(t('remove'))}+item.name,action:'event'}]});}
if(items.length<8)body.push({id:'add',type:'button',label:${JSON.stringify(t('addDish'))},action:'event'});
body.push({id:'tax',type:'number',label:${JSON.stringify(t('extrasCny'))},bind:'tax',min:0,max:100000,step:.01});
if(unassigned||!base&&taxCents)body.push({id:'warning',type:'text',value:${JSON.stringify(t('unallocated'))}});
const results=names.map((name,i)=>[name,'¥ '+((cents[i]+fees[i])/100).toFixed(2)]);
body.push({id:'results',type:'facts',label:${JSON.stringify(t('sharesSoFar'))},rows:results},{id:'total',type:'metric',label:${JSON.stringify(t('totalAllocatedCny'))},value:((base+(base?taxCents:0))/100).toFixed(2)}, {id:'copy',type:'button',label:${JSON.stringify(t('copySplit'))},action:'copy',value:results.map(r=>r.join('：')).join('\\n')});
ui.render({version:1,title:${JSON.stringify(t('itemizedBill'))},state,body});}
ui.onEvent(({key,value})=>{if(key==='add'&&items.length<8)items.push({id:next++,name:${JSON.stringify(t('newDish'))},cost:0,who:[true,true,true]});else if(key.startsWith('remove'))items=items.filter(item=>item.id!==Number(key.slice(6)));else if(key==='tax')tax=value;else if(key.startsWith('name'))names[Number(key.slice(4))]=value;else for(const item of items){if(key==='dish'+item.id)item.name=value;if(key==='cost'+item.id)item.cost=value;for(let i=0;i<3;i++)if(key==='who'+item.id+'-'+i)item.who[i]=value;}
ui.save({saved:JSON.stringify({names,items,next,tax})});draw();});draw();
`,
);

export const arcade = app(
  t('pixelBrickBreaker'),
  `
let x=200,y=210,vx=65,vy=-85,paddle=160,last=0,score=0,over=false,bricks=Array(15).fill(true);
function reset(){x=200;y=210;vx=65;vy=-85;paddle=160;last=0;score=0;over=false;bricks=Array(15).fill(true);}
function draw(){const shapes=[{type:'rect',x:0,y:0,width:400,height:300,color:'muted',strokeWidth:1},{type:'rect',x:paddle,y:275,width:80,height:10,color:'text',fill:'text'},{type:'circle',x,y,r:6,color:'accent',fill:'text'}];bricks.forEach((on,i)=>{if(on)shapes.push({type:'rect',x:15+(i%5)*76,y:25+Math.floor(i/5)*24,width:66,height:14,color:'accent'});});ui.render({version:1,title:${JSON.stringify(t('pixelBrickBreaker'))},state:{part:'all'},body:[{id:'score',type:'facts',rows:[[${JSON.stringify(t('score'))},score],[${JSON.stringify(commonText('status'))},over?(score===15?${JSON.stringify(t('allBricksCleared'))}:${JSON.stringify(t('missedTheBallTryAgain'))}):${JSON.stringify(t('playing'))}]]},{id:'board',type:'diagram',label:${JSON.stringify(t('brickBreakerGame'))},bind:'part',width:400,height:300,parts:[],shapes},{id:'controls',type:'row',children:[{id:'left',type:'button',action:'event',label:${JSON.stringify(t('moveLeft'))}},{id:'right',type:'button',action:'event',label:${JSON.stringify(t('moveRight'))}},{id:'reset',type:'button',action:'event',label:${JSON.stringify(t('newGame'))}}]},{id:'help',type:'text',value:${JSON.stringify(t('gameHint'))}}]});}
ui.onEvent(({key})=>{if(key==='left')paddle=Math.max(0,paddle-35);if(key==='right')paddle=Math.min(320,paddle+35);if(key==='reset')reset();draw();});
ui.onTick(t=>{const dt=last?Math.min(.15,t-last):0;last=t;if(over)return;x+=vx*dt;y+=vy*dt;if(x<6){x=6;vx=Math.abs(vx);}if(x>394){x=394;vx=-Math.abs(vx);}if(y<6){y=6;vy=Math.abs(vy);}for(let i=0;i<bricks.length;i++){const bx=15+(i%5)*76,by=25+Math.floor(i/5)*24;if(bricks[i]&&x>=bx-6&&x<=bx+72&&y>=by-6&&y<=by+20){bricks[i]=false;score++;vy=-vy;break;}}if(vy>0&&y>=269&&y<=285&&x>=paddle&&x<=paddle+80){y=269;vy=-Math.abs(vy);}if(y>306||score===15)over=true;draw();});draw();
`,
);
