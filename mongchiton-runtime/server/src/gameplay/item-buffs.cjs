// Values/durations from resolved-data/original-mall.json. No guessed effects.
const rules = Object.freeze({
  2014: { duration:10000, resource:'hp', amount:30000 },
  2015: { duration:10000, resource:'mp', amount:30000 },
  2016: { duration:10000, resource:'pp', amount:1000 },
  2018: { duration: 180000 },
  2019: { duration: 180000 },
  2020: { duration: 180000 },
  2021: { duration: 180000 },
  // Descriptions (publisher goods / original mall): 1101 "trong vòng 1 giờ ... nhận được thêm nhiều kinh nghiệm",
  // 1216/1217 "[Thuốc quý hiếm] Trong vòng một giờ sau khi dùng, kinh nghiệm đánh quái tăng 5/10 lần",
  // 1102 "trong vòng 1 giờ ngồi thiền sẽ nhận được thêm nhiều chân khí". expMult / zhenqiMult are the
  // factors the item names carry (x2 / x5 / x10).
  1101: { duration: 3600000, expMult: 2 },
  1216: { duration: 3600000, expMult: 5 },
  1217: { duration: 3600000, expMult: 10 },
  1102: { duration: 3600000, zhenqiMult: 2 },
});
function active(role,id,now=Date.now()) {return (role.combat?.effects?.[id]?.until || 0)>now;}
function modify(role,s,now=Date.now()) {
  if(active(role,2018,now))s.atk=Math.floor(s.atk*1.1);
  if(active(role,2019,now)){s.hp=Math.floor(s.hp*1.1);s.mp=Math.floor(s.mp*1.1);s.pp+=50;}
  if(active(role,2020,now))s.def=Math.floor(s.def*1.1);
  if(active(role,2021,now)){s.crit=Math.floor(s.crit*1.1);s.dodge=Math.floor(s.dodge*1.05);}
  return s;
}
// Strongest active factor wins; potions of the same kind never multiply each other.
function strongest(role,key,now){let best=1;for(const [id,rule] of Object.entries(rules))if(rule[key]>best&&active(role,Number(id),now))best=rule[key];return best;}
// Kill EXP factor from Kinh Nghiệm Đơn x2/x5/x10.
function expMultiplier(role,now=Date.now()) {return strongest(role,'expMult',now);}
// Chân khí factor from Chân Khí x2. Applied to Bế Quan claims (biguan.cjs), the server's only
// meditation-style chân khí source; pills, feast and arena chân khí are not affected.
function zhenqiMultiplier(role,now=Date.now()) {return strongest(role,'zhenqiMult',now);}
// Auto-fight checkboxes "Tự dùng [Kinh Nghiệm Đơn] x2" / "[Chân Khí Đơn] x2": use the x2 pill again
// once its effect has run out. Any active pill of the same kind (x2 or stronger) counts as running,
// and the x5/x10 pills are never spent automatically.
const AUTO_PILLS = [['isAutoUseCharExp', 1101, 'expMult'], ['isAutoUseCharZhenqi', 1102, 'zhenqiMult']];
function autoPills(role, config, now = Date.now()) {
  return AUTO_PILLS.filter(([flag, , key]) => config[flag] && strongest(role, key, now) <= 1)
    .map(([, id]) => role.inventory?.slots.find((it) => it.id === id && it.slot >= 100 && it.count > 0))
    .filter(Boolean);
}
function create({effects,stats,mana,save,now=Date.now}) {
  function use(ws,item,def,desc,count,notice) {
    const rule=rules[item.id];if(!rule)return false;
    if(!ws.ready||!ws.entity){notice('Hãy đợi nhân vật vào bản đồ.');return true;}
    if(count!==1){notice('Mỗi lần chỉ dùng một thuốc buff.');return true;}
    if(active(ws.role,item.id,now())){notice('Hiệu quả này vẫn còn, chưa cần dùng thêm.');return true;}
    for(const key of ['expMult','zhenqiMult'])if(rule[key]&&strongest(ws.role,key,now())>=rule[key]){notice('Đang có thuốc cùng loại mạnh hơn hoặc bằng, chưa cần dùng thêm.');return true;}
    const r=ws.role,max=stats(r);
    if((r.combat.hp??max.hp)<=0){notice('Không thể dùng thuốc khi đã tử vong.');return true;}
    if(effects.blocked(ws.entity)){notice('Không thể dùng thuốc khi đang bị khống chế.');return true;}
    if(rule.resource){
      if((r.combat.pvpUntil||0)>now()){notice('Thuốc hồi phục này vô hiệu khi PK.');return true;}
      const current=rule.resource==='mp'?mana(ws):Math.min(max[rule.resource],r.combat[rule.resource]??max[rule.resource]);
      if(current>=max[rule.resource]){notice('Chỉ số này đã đầy.');return true;}
    }
    // Increasing a resource cap does not refill the resource.
    r.combat.hp=Math.min(max.hp,r.combat.hp??max.hp);
    r.combat.mp=mana(ws);
    r.combat.pp=Math.min(max.pp,r.combat.pp??max.pp);
    item.count--;
    effects.apply(ws.entity,{id:item.id,icon:def.icon,name:def.name,desc,duration:rule.duration,status:0,flags:5,itemBuff:true,...(rule.resource?{tickMs:1000,resource:rule.resource,recovery:rule.amount/rule.duration}: {})});
    save();return true;
  }
  return {use};
}
function recover(ws,e,elapsed,{stats,mana,now=Date.now}) {
  if(!e.resource || !ws?.role)return false;
  if(!ws.ready || (ws.readyState!==undefined&&ws.readyState!==1))return true;
  const r=ws.role,max=stats(r),key=e.resource;
  if((r.combat.hp??max.hp)<=0 || (r.combat.pvpUntil||0)>now())return true;
  const exact=(e.remainder||0)+elapsed*e.recovery,n=Math.floor(exact);e.remainder=exact-n;
  const current=key==='mp'?mana(ws):Math.min(max[key],r.combat[key]??max[key]);
  r.combat[key]=Math.min(max[key],current+n);return true;
}
module.exports={rules,autoPills,active,modify,expMultiplier,zhenqiMultiplier,create,recover};
