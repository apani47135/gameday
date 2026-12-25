// Fake league shaped like the real API responses, so the demo exercises the same code.
const DEMO = (() => {
  const teams = ['KC','BUF','PHI','DET','SF','BAL','CIN','MIA'];
  const pos = ['QB','RB','RB','WR','WR','TE','K'];
  const players = {}, rosters = [], users = [], matchups = [];
  const names = ['Your Squad','Gridiron Goblins','Fourth and Wrong','Waiver Wizards','Punt Intended','Red Zone Rebels'];
  names.forEach((n,i) => {
    const starters = pos.map((p,j) => {
      const id = `d${i}_${j}`;
      players[id] = {full_name:`Demo ${p} ${i*7+j+1}`, position:p, team:teams[(i+j*3)%8]};
      return id;
    });
    users.push({user_id:'u'+(i+1), display_name:n});
    rosters.push({roster_id:i+1, owner_id:'u'+(i+1)});
    const pp = Object.fromEntries(starters.map(id => [id, Math.round(Math.random()*140)/10]));
    matchups.push({roster_id:i+1, matchup_id:Math.floor(i/2)+1, starters, players_points:pp});
  });
  const total = m => m.points = Math.round(Object.values(m.players_points).reduce((a,b) => a+b, 0)*100)/100;
  matchups.forEach(total);
  let tick = 0;
  function advance(){
    tick++;
    const m = matchups[tick % 2 ? 0 : Math.random()*6|0];
    const id = m.starters[Math.random()*7|0];
    const d = tick % 5 === 0 ? -2 : [4.5,6.8,9.2][tick%3];
    m.players_points[id] = Math.round((m.players_points[id]+d)*10)/10;
    total(m);
  }
  const events = [0,1,2,3].map(i => ({id:'g'+i,
    status:{period:4-i%2, type:{state:i<3?'in':'pre', shortDetail:i<3?`${7-i}:12 - ${4-i%2 === 3 ? "3rd" : "4th"}`:'7:15 PM'}},
    competitions:[{competitors:[
      {homeAway:'away', score:i<3?String(17+i*3):'0', team:{abbreviation:teams[i*2]}},
      {homeAway:'home', score:i<3?String(20+i):'0', team:{abbreviation:teams[i*2+1]}}]}]}));
  return {async fetch(url){
    if (url.includes('/players/')) return players;
    if (url.includes('/state/')) return {display_week:16};
    if (url.includes('/matchups/')) { advance(); return structuredClone(matchups); }
    if (url.includes('/winners_bracket')) return [{r:2,m:1,t1:1,t2:2},{r:2,m:2,t1:3,t2:4},{r:2,m:3,t1:5,t2:6,p:5}];
    if (url.includes('/users')) return users;
    if (url.includes('/rosters')) return rosters;
    if (url.includes('/scoreboard')) return {events};
    if (url.includes('/summary')) return {scoringPlays:[]};
    return {name:'Demo League', settings:{playoff_week_start:15}};
  }};
})();
