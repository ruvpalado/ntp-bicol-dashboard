// Execute the real filter renderer with isolated facility rosters in both page layouts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync('vendor/dashboard_js_full.txt', 'utf8');
const dom = new JSDOM('<div id="filterbar"></div>', { runScripts: 'outside-only' });
const w = dom.window;
w.eval(`
var state={page:'ALBAY',province:null,module:'cnr',muni:'ALL',facility:'ALL',period:'monthly',periodValue:'ALL',labSub:'summary'};
var GEO={ALBAY:{SINGLE:['A'],MULTI:['B','C'],DUPLICATE:['D','D'],INELIGIBLE:['E','F'],MIXED:['G','H']}};
var GEO_MN={ALBAY:{SINGLE:['MN A'],MULTI:['MN B','MN C']}};
var GEO_MN_SHEET=GEO_MN;
var IDOTS_DOTS_FACILITIES=new Set(['A','B','C','D','G']);
var CNR_REFERRING_WITH_DATA=new Set(['H']);
var RTDL_FACILITIES=new Set(['A','B','C']);
var DSSM_FACILITIES=new Set(['A','B','C']);
var PARAGO_FACILITIES=new Set(['A','B','C']);
var SCREENING_EXCLUDED_FACILITIES=new Set();
var OPS=['ALBAY'],ALLP=['ALBAY'],LABEL={ALBAY:'Albay'},EFFECTIVE_SINGLE_FACILITY=null;
var MN_SUMMARY_VALUE='__MN_SUMMARY__';
function isRtdlRestricted(){return state.module==='lab' && state.labSub==='genxpert_exam';}
function isLabFacilityRestricted(){return state.module==='lab' && state.labSub!=='summary';}
function titleCase(s){return s;}
function facilityUsesMN(){return state.module==='mn'||state.muni==='__MN__';}
function facilityOptionsHtml(facs,mn){return '<option value="ALL">All Facilities</option>'+facs.map(f=>'<option value="'+f+'">'+f+'</option>').join('')+(mn?'<option value="__MN_SUMMARY__">MN Facilities</option>':'');}
function rtdlFacilityLabel(f){return f;} function labFacilityLabel(f){return f;}
function labFacilityEmptyLabel(){return null;} function periodValueOptions(){return '<option value="ALL">All</option>';}
function renderAll(){renderFilterBar();} function renderKPIRow(){} function renderDataAnalysis(){} function renderModule(){} function currentNode(){return {};}
`);
w.eval(source.slice(source.indexOf('function selectableFacilities('), source.indexOf('function periodValueOptions(){')));
function values(id) { return [...w.document.getElementById(id).options].map(o => o.value); }
function change(id, value) { const el = w.document.getElementById(id); el.value=value; el.dispatchEvent(new w.Event('change')); }
let checks=0;
try {
  for (const page of ['REGION','ALBAY']) {
    for (const module of ['cnr','tsr','tpt','screening','pict','target','mn','lab','awards','bicolnetwork']) {
      w.eval(`Object.assign(state,{page:${JSON.stringify(page)},province:'ALBAY',module:${JSON.stringify(module)},muni:'ALL',facility:'ALL',labSub:'summary'});renderFilterBar();`);
      const munis=values('fMuni');
      assert.ok(!munis.includes('SINGLE'), `${page}/${module}: singleton hidden`);
      assert.ok(!munis.includes('DUPLICATE'), 'duplicate entries do not count as multiple facilities');
      assert.ok(munis.includes('MULTI'), `${page}/${module}: multiple facilities visible`);
      assert.ok(munis.includes('__MN__'), `${page}/${module}: MN category included`);
      assert.equal(w.document.getElementById('fMuni').disabled, false);
      assert.ok(values('fFacility').includes(module==='mn'?'MN A':'A'), `${page}/${module}: singleton facility retained`);
      if(['tsr','tpt','screening','pict','target'].includes(module)) assert.ok(!munis.includes('MIXED'), 'count uses selectable IDOTS/DOTS, not unrelated types');
      change('fMuni','MULTI');
      assert.ok(values('fFacility').includes(module==='mn'?'MN B':'B'));
      assert.ok(!values('fFacility').includes(module==='mn'?'MN A':'A'));
      change('fMuni','__MN__');
      assert.ok(values('fFacility').includes('MN A'), `${page}/${module}: MN category has selectable MN facilities`);
      assert.equal(w.document.getElementById('fFacility').disabled,false);
      checks++;
    }
    for (const sub of ['genxpert_exam','dssm','parago']) {
      w.eval(`Object.assign(state,{page:${JSON.stringify(page)},province:'ALBAY',module:'lab',labSub:${JSON.stringify(sub)},muni:'ALL',facility:'ALL'});renderFilterBar();`);
      assert.deepEqual(values('fMuni'),['ALL','MULTI','__MN__']);
      assert.deepEqual(values('fFacility'),['ALL','A','B','C']);
      change('fMuni','MULTI');
      assert.deepEqual(values('fFacility'),['ALL','B','C']);
      checks++;
    }
  }
  w.eval(source.slice(source.indexOf('function mnFacilityMuni('), source.indexOf('// Builds the Facility')));
  w.eval(source.slice(source.indexOf('function currentNodeRaw(){'), source.indexOf('const KEEP_UPPER')));
  w.eval("var NODES={'P|ALBAY':{id:'province'},'F|ALBAY|SINGLE|MN A':{id:'mn'},'F|ALBAY|SINGLE|A':{id:'single'}};");
  for (const page of ['REGION','ALBAY']) {
    w.eval(`Object.assign(state,{page:${JSON.stringify(page)},province:'ALBAY',module:'cnr',muni:'__MN__',facility:'MN A'});`);
    assert.equal(w.eval('currentNodeRaw().node.id'),'mn', 'MN category resolves a real facility node, not __MN__ as a town');
    w.eval("state.facility='ALL';");
    assert.equal(w.eval('currentNodeRaw().node.id'),'province');
    w.eval("state.muni='ALL';state.facility='A';");
    assert.equal(w.eval('currentNodeRaw().node.id'),'single', 'hidden town facility still resolves its own node');
  }
  // A stale municipality selection must not leave the browser showing ALL while state is hidden.
  w.eval("Object.assign(state,{module:'tsr',muni:'SINGLE',facility:'A'});renderFilterBar();");
  assert.equal(w.eval('state.muni'),'ALL');
  assert.ok(values('fFacility').includes('A'));
  // No qualifying municipalities must not disable the independent Facility dropdown.
  w.eval("GEO.ALBAY={SINGLE:['A']};GEO_MN={};state.muni='ALL';renderFilterBar();");
  assert.deepEqual(values('fMuni'),['ALL']);
  assert.equal(w.document.getElementById('fMuni').disabled,true);
  assert.deepEqual(values('fFacility'),['ALL','A']);
  assert.equal(w.document.getElementById('fFacility').disabled,false);
  console.log(`PASS: ${checks} module/layout combinations; singleton facilities retained, distinct eligible counts, MN category, lab rosters, stale state and singleton-only province`);
} finally { w.close(); }
