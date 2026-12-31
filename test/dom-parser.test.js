import test from 'node:test';
import assert from 'node:assert/strict';
import { isTargetSupplyArea, koreanPriceToManwon, selectRenderedListings } from '../src/dom-parser.js';

test('converts Korean asking prices to 만원', () => {
  assert.equal(koreanPriceToManwon('17억 5,000'), 175000);
  assert.equal(koreanPriceToManwon('17억'), 170000);
});

test('parses rendered cards and keeps cheapest three in the area', () => {
  const cards = [
    { href: '/articles/1', text: '마곡엠밸리1단지 104동\n매매 17억 5,000\n아파트 119C㎡ (전용84.92C) 고/13층 남향\n확인매물 2026.08.14\n중개사 2곳에서 등록했어요' },
    { href: '/articles/2', text: '마곡엠밸리1단지 104동\n매매 17억\n아파트 119C㎡ (전용84.92C) 저/13층 남향\n"추천 매물"\n확인매물 2026.08.13' },
    { href: '/articles/3', text: '마곡엠밸리1단지 104동\n매매 18억\n아파트 119C㎡ (전용84.92C) 중/13층 남향\n확인매물 2026.08.12' },
    { href: '/articles/30', text: '마곡엠밸리1단지 104동\n매매 18억\n아파트 119C㎡ (전용84.92C) 중/13층 남향\n확인매물 2026.08.11' },
    { href: '/articles/4', text: '다른 면적 101동\n매매 10억\n아파트 84㎡ 중/10층\n확인매물 2026.08.12' },
  ];
  const rows = selectRenderedListings(cards, { complexNumber: 107482, complexName: '마곡엠밸리1단지' });
  assert.deepEqual(rows.map((row) => row.articleNumber), ['2', '1', '3']);
  assert.equal(rows[0].articleFeatureDescription, '추천 매물');
  assert.equal(rows[1].realtorCount, 2);
});

test('keeps a representative card when its grouped article number is hidden', () => {
  const cards = [{
    href: '',
    text: '마곡엠밸리1단지 104동\n매매 17억\n아파트119C㎡ (전용84.92C)저/13층남향\n확인매물 2026.08.28\n중개사 2곳에서 등록했어요',
  }];
  const rows = selectRenderedListings(cards, { complexNumber: 107482, complexName: '마곡엠밸리1단지' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].articleNumber, '');
  assert.equal(rows[0].dealPrice, 170000);
  assert.equal(rows[0].realtorCount, 2);
});

test('parses supply area labels with a digit suffix', () => {
  const cards = [{
    href: '/articles/5',
    text: '래미안퍼스티지 125동\n매매 35억 5,000\n아파트114L2㎡ (전용84.93L2) 10/29층\n확인매물 2026.11.26',
  }];
  const rows = selectRenderedListings(cards, { complexNumber: 23759, complexName: '래미안퍼스티지' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].supplySpace, 114);
  assert.equal(rows[0].supplySpaceName, '114L2㎡');
});

test('keeps up to three listings for each distinct supply type', () => {
  const cards = [
    ...[1, 2, 3, 4].map((number) => ({ href: `/articles/${number}`, text: `단지 101동 매매 ${10 + number}억 아파트 119A㎡ (전용84.9) ${number}/20층` })),
    ...[5, 6, 7, 8].map((number) => ({ href: `/articles/${number}`, text: `단지 101동 매매 ${10 + number}억 아파트 119C㎡ (전용84.9) ${number}/20층` })),
  ];
  const rows = selectRenderedListings(cards, { complexNumber: 1, complexName: '단지' });
  assert.equal(rows.length, 6);
  assert.deepEqual(rows.map((item) => item.supplySpaceName),
    ['119A㎡', '119A㎡', '119A㎡', '119C㎡', '119C㎡', '119C㎡']);
});

test('includes 40s only for a complex configured through 49 pyeong', () => {
  const cards = [
    { href: '/articles/101', text: '올림픽훼밀리타운 101동 매매 20억 아파트 112㎡ (전용84) 10/20층' },
    { href: '/articles/102', text: '올림픽훼밀리타운 101동 매매 25억 아파트 138㎡ (전용110) 10/20층' },
    { href: '/articles/103', text: '올림픽훼밀리타운 101동 매매 30억 아파트 164㎡ (전용135) 10/20층' },
    { href: '/articles/104', text: '올림픽훼밀리타운 101동 매매 35억 아파트 166㎡ (전용140) 10/20층' },
  ];
  const family = { complexNumber: 999, complexName: '올림픽훼밀리타운', maxPyeong: 49 };
  assert.deepEqual(selectRenderedListings(cards, family).map((row) => row.articleNumber), ['101', '102', '103']);
  assert.deepEqual(selectRenderedListings(cards, { ...family, maxPyeong: undefined })
    .map((row) => row.articleNumber), ['101']);
  assert.equal(isTargetSupplyArea(138, family), true);
  assert.equal(isTargetSupplyArea(166, family), false);
});
