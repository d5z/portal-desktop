import {describe,it,expect} from 'vitest';
import {firstAfter, limitOverscan} from '../../desktop/renderer/chat/models/scroll-position';

describe('ordered message boundaries',()=>{
  it('counts messages below the viewport, including a partially visible last bubble',()=>{
    const bottoms=[60,140,500,900];
    const below=(edge:number)=>bottoms.length-firstAfter(bottoms.length,edge,i=>bottoms[i]);
    expect(below(0)).toBe(4);
    expect(below(140)).toBe(2);
    expect(below(750)).toBe(1);
    expect(below(900)).toBe(0);
    expect(firstAfter(0,0,()=>{throw Error('empty');})).toBe(0);
  });
  it('handles equal positions and keeps geometry reads logarithmic for long histories',()=>{
    const positions=[10,10,10,30];
    expect(firstAfter(4,10,i=>positions[i])).toBe(3);
    let reads=0;
    expect(firstAfter(10000,4999,i=>{reads++;return i;})).toBe(5000);
    expect(reads).toBeLessThanOrEqual(14);
  });
});

describe('variable-height conversation overscan', () => {
  const rows = [80, 32000, 60, 150, 1200, 35000, 20, 20].map((size, i) => ({index: i + 30, size}));
  it('drops distant replies while keeping the full visible range and adjacent rows', () => {
    expect(limitOverscan(rows, {startIndex: 33, endIndex: 34}, 800)).toEqual(rows.slice(2, 6));
    expect(limitOverscan(rows, {startIndex: 34, endIndex: 34}, 800)).toEqual(rows.slice(2, 6));
  });
  it('keeps both ends navigable and does not trim before measurement', () => {
    expect(limitOverscan(rows, {startIndex: 30, endIndex: 30}, 800)).toEqual(rows.slice(0, 2));
    expect(limitOverscan(rows, {startIndex: 37, endIndex: 37}, 800)).toEqual(rows.slice(6));
    expect(limitOverscan(rows, null, 0)).toBe(rows);
    expect(limitOverscan(rows, {startIndex: 33, endIndex: 34}, 100000)).toBe(rows);
  });
});
