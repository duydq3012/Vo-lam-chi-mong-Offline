const rules=require('../../data/mount-rules.json'),models=require('../../data/mount-models.json');
const samples=require('../../data/mount-stat-samples.json').samples;
function prepare(m){
 m.quality??=0;m.grade??=1;m.exp??=0;m.savvy??=0;m.pots??=[0,0,0,0];m.extra??=[0,0,0,0];m.apt??=[0,0,0,0];m.skills??=[];
 if(!m.statVersion){
  const matching=samples.filter(s=>s.horseId===m.horseId),pool=matching.length?matching:samples.filter(s=>s.horseId===12111);
  const sample=pool[Math.floor(Math.random()*pool.length)];
  const oldPots=m.pots.slice(),oldSavvy=m.savvy;
  m.statBase={horseId:sample.horseId,adds:sample.adds.slice(),dreams:sample.dreams.slice(),dream:sample.dream,pots:sample.pots.map(p=>p.now),savvy:sample.savvy,grade:sample.grade,quality:sample.quality,expMax:sample.expMax,cost:sample.cost,useLevel:sample.useLevel};
  m.pots=sample.pots.map((p,i)=>p.now+oldPots[i]);m.potMax=sample.pots.map(p=>p.max);m.savvy=sample.savvy+oldSavvy;
  m.quality=Math.max(m.quality,sample.quality);m.dream??=sample.dream;m.dreamSavvy=sample.dreamSavvy;m.dreamSkill=sample.dreamSkill;m.dreamPot=sample.dreamPot;m.icon=sample.icon;
  if(!m.skillVersion&&!m.skills.length)m.skills=sample.skills.slice();m.statVersion=1;
 }
 if(!m.statBase.dreams){const sample=samples.find(s=>s.horseId===m.statBase.horseId&&s.savvy===m.statBase.savvy)||samples.find(s=>s.horseId===m.statBase.horseId)||samples[0];m.statBase.dreams=sample.dreams.slice();m.statBase.dream=sample.dream;}
 if(!m.skillVersion){if(!m.skills.length)m.skills=[55002];m.skillVersion=1;}
 // Raising quality lifts each potential cap by qualityPotStep % of the breed's captured cap per step (LOCAL).
 m.potBase??=m.potMax.slice();m.potMax=potCap(m,m.quality);
 m.dream??=0;m.spirit??=0;m.made??=0;m.gear??=[];m.cooldowns??={};return m;
}
function potCap(m,quality){const step=(rules.qualityPotStep??25)/100,up=Math.max(0,quality-(m.statBase?.quality||0));return m.potBase.map(v=>Math.min(Math.max(v,rules.maxPot||v),Math.round(v*(1+up*step))));}
// Lĩnh ngộ (LOCAL rates; the rule itself is the client's own tooltip): with savvy above savvySkillFrom a
// successful savvy practice may teach one new skill, a grade-up only rarely; at most maxSkills, and a mount
// that already knows 3 or more may forget one old skill in place of keeping it. Returns {learned, forgot}.
function learn(m,pool,source,random=Math.random){prepare(m);const from=rules.savvySkillFrom??60;if(m.savvy<=from)return null;
 const chance=source==='grade'?(rules.gradeSkillRate??2):(rules.savvySkillRate??20)+(m.savvy-from)*(rules.savvySkillStep??1);
 if(random()*100>=chance)return null;
 const fresh=pool.filter(id=>!m.skills.includes(id));if(!fresh.length)return null;
 const learned=fresh[Math.floor(random()*fresh.length)];let forgot=0;
 if(m.skills.length>=3&&(m.skills.length>=(rules.maxSkills??8)||random()*100<(rules.forgetSkillRate??30))){const i=Math.floor(random()*m.skills.length);forgot=m.skills[i];m.skills[i]=learned;}
 else m.skills.push(learned);
 return {learned,forgot};}
function expMax(m){prepare(m);return m.statBase.expMax*m.grade;}
function gain(m,amount){prepare(m);const was=m.grade;m.exp+=amount;while(m.grade<rules.maxGrade&&m.exp>=expMax(m)){m.exp-=expMax(m);m.grade++;}if(m.grade>=rules.maxGrade)m.exp=0;return m.grade-was;}
// Preserve observed base bonuses; incremental growth remains local balance.
function baseValues(m){prepare(m);const base=m.statBase,p=m.pots.map((v,i)=>Math.max(0,v-base.pots[i])+m.extra[i]+m.apt[i]),grade=Math.max(0,m.grade-base.grade);
 const delta=[grade*10+p[3]*2,p[3],Math.floor(p[3]/2),grade*2+p[0],grade+p[1],Math.floor(p[2]/4),Math.floor(p[2]/2),0,0];
 const factor=(1+Math.max(0,m.quality-base.quality)*.25)*(1+Math.max(0,m.savvy-base.savvy)/100)*(m.spirit===100?1.1:1);
 // Movement comes from the current breed, never the captured fallback sample.
 // Quality/aptitude multipliers do not replace the breed's movement entry.
 return base.adds.map((v,i)=>i===8?(models[m.horseId]?.[2]??v):Math.floor((v+delta[i])*factor));
}
function dreamValues(m){const vals=baseValues(m),b=m.statBase;return vals.map((v,i)=>Math.max(0,b.dreams[i]+Math.floor((v-b.adds[i])*m.dream/100)+Math.floor(b.adds[i]*(m.dream-b.dream)/100)));}
function values(m){const base=baseValues(m),dream=dreamValues(m);return base.map((v,i)=>v+dream[i]);}
function pay(r,coins,items){const needs=new Map();for(const [id,n]of items)if(n>0)needs.set(id,(needs.get(id)||0)+n);if((r.copper||0)<coins)return 'Không đủ đồng.';const bag=r.inventory?.slots||[];for(const [id,n]of needs)if(bag.filter(i=>i.slot>=100&&i.id===id).reduce((s,i)=>s+i.count,0)<n)return 'Không đủ '+(require('./inventory.cjs').itemDefinitions.find(d=>d.id===id)?.name||'nguyên liệu')+'.';r.copper-=coins;require('../monitoring/economy.cjs').sink(r,'upgrade',coins);for(const [id,n]of needs){let left=n;for(const it of bag)if(it.slot>=100&&it.id===id){const used=Math.min(left,it.count);it.count-=used;left-=used;}}if(r.inventory)r.inventory.slots=bag.filter(i=>i.count>0);return null;}
module.exports={prepare,potCap,learn,baseValues,dreamValues,values,gain,expMax,pay,rules};
