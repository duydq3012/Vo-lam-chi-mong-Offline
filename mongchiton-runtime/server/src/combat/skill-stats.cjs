// Numeric increments are transcribed from the shipped skill descriptions.
// A learned skill's level, plus the levels Dịch Cân Kinh (+N on Cách Không Độ Khí / Từ Hàng Phổ Độ)
// and Giáng Long Thập Bát Chưởng ("Tầng võ học cộng thêm") add on top of it.
const kungfuBonus=(role,id)=>require('../gameplay/dck.cjs').skillBonus(role,id)+require('../gameplay/gl18.cjs').skillBonus(role,id)
  +require('../gameplay/dantian.cjs').skillBonus(role,id)+require('../gameplay/jingjie.cjs').skillBonus(role,id);
function level(role,id) {
  const n=role.known?.[id]?.level;
  return Number.isSafeInteger(n)&&n>0?n+kungfuBonus(role,id):0;
}
function passiveStats(role) {
  return {hp:level(role,53001)*12,mp:level(role,53002)*6,pp:level(role,53003),
    atk:level(role,53004)*4,def:level(role,53005)*2.8,dodge:level(role,53006)*4,crit:level(role,53007)*1.2};
}
function drainAmount(role,victim,damage) {
  const resistance=level(victim||{},53016)*0.015;
  return Math.floor(Math.max(0,damage)*Math.min(1,Math.max(0,level(role,52001)*0.05-resistance)));
}
function roll(chance,random=Math.random){return chance>0&&random()<Math.min(1,chance);}
module.exports={level,passiveStats,drainAmount,roll};
